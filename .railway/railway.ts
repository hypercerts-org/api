import { defineRailway, github, preserve, project, service } from "railway/iac";

// Named partial: `railway config plan/apply` manages only the resources declared here, so it can
// never delete or change other services in the Railway environment. Never run it without a partial.
export const partial = "record-validator";

// Per Railway environment (case-insensitive): HappyView's database service, and the branch the
// validator deploys from. The branch matches the API's deploy branch for that environment, so the
// validator's Lexicon rules (which decide what the API hides) change only when that API does.
interface EnvironmentSettings {
  database: string;
  branch: string;
}

const ENVIRONMENTS: Record<string, EnvironmentSettings> = {
  production: { database: "api-db-production", branch: "production" },
  staging: { database: "api-db-staging", branch: "staging" },
  test: { database: "api-db-test", branch: "main" },
};

/** Settings for a Railway environment; throws if it is not mapped. */
function environmentSettings(environment: string | undefined): EnvironmentSettings {
  const settings = ENVIRONMENTS[(environment ?? "").toLowerCase()];
  if (!settings) {
    throw new Error(
      `No record-validator settings for Railway environment "${environment ?? ""}". ` +
        "Add it to ENVIRONMENTS in .railway/railway.ts.",
    );
  }
  return settings;
}

export default defineRailway((ctx) => {
  const { database, branch } = environmentSettings(ctx.environment ?? ctx.environmentName);
  const recordValidator = service("record-validator", {
    // No rootDirectory: the Dockerfile builds from the repository root.
    source: github("hypercerts-org/api", { branch }),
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
      // HappyView's database for this environment, as a Railway reference variable. For now this is
      // HappyView's owner role; once RUNTIME_DB_ROLE is used, point it at the runtime role instead.
      DATABASE_URL: `\${{${database}.DATABASE_URL}}`,
      // Optional: HappyView's owner role for the pre-deploy command. Unset means migrate uses DATABASE_URL.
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
