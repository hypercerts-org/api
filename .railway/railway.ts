import { defineRailway, github, preserve, project, service } from "railway/iac";

// Named partial: `railway config plan/apply` manages only the resources declared here, so it can
// never delete or change other services in the Railway environment. Never run it without a partial.
export const partial = "record-validator";

export default defineRailway(() => {
  const recordValidator = service("record-validator", {
    // No rootDirectory: the Dockerfile builds from the repository root.
    source: github("hypercerts-org/api", { branch: "main" }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "packages/record-validator/Dockerfile",
      watchPatterns: [
        "packages/record-validator/**",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
        "package.json",
        "tsconfig.base.json",
      ],
    },
    // Applies hc_validation migrations and grants the runtime role access before the new version starts.
    preDeploy: "node dist/migrate.js",
    start: "node dist/main.js",
    healthcheck: "/health",
    healthcheckTimeout: 60,
    deploy: { restartPolicyType: "ALWAYS" },
    // One instance only: a second one would wait on the advisory lock as a standby.
    replicas: 1,
    env: {
      // Runtime role (read happyview_records, write hc_validation only); used by the worker.
      DATABASE_URL: preserve(),
      // HappyView's owner role; used only by the pre-deploy command.
      MIGRATE_DATABASE_URL: preserve(),
      // Name of the runtime role, so migrate can grant it access.
      RUNTIME_DB_ROLE: preserve(),
      // Optional tuning. Apply deletes service variables missing from this map, so list every
      // variable the worker reads; preserve() of an unset variable changes nothing.
      POLL_INTERVAL_MS: preserve(),
      POLL_OVERLAP_MS: preserve(),
      BATCH_SIZE: preserve(),
      LOG_LEVEL: preserve(),
    },
  });

  return project("hypercerts", { resources: [recordValidator] });
});
