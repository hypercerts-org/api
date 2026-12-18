import { Button, Input, Select } from "@hypercerts-org/ui-react";
import { type AnyApiReferenceConfiguration, ApiReferenceReact } from "@scalar/api-reference-react";
import { type ChangeEvent, type FormEvent, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createClientConfiguration } from "./client-configuration.mjs";
import { createPresentationSpec, normalizeBaseUrl } from "./presentation.mjs";
import "./styles.css";

type ExplorerProps = {
  spec: Record<string, unknown>;
  servers: { label: string; url: string }[];
  name: string;
  guide: string;
  filename: string;
  introduction: string;
  interactive?: boolean;
};

export function mountExplorer(root: HTMLElement, props: ExplorerProps) {
  createRoot(root).render(<Explorer {...props} />);
}

export function Explorer({
  spec,
  servers: configuredServers,
  name,
  guide,
  filename,
  introduction,
  interactive = false,
}: ExplorerProps) {
  const [defaultServer] = configuredServers;
  if (!defaultServer) throw new Error("Configure at least one server");
  const [serverMode, setServerMode] = useState(defaultServer.url);
  const [activeServer, setActiveServer] = useState(defaultServer.url);
  const [customServer, setCustomServer] = useState("");
  const [customError, setCustomError] = useState("");

  const activeSpec = useMemo(
    () => createPresentationSpec(spec, activeServer, introduction),
    [spec, activeServer, introduction],
  );
  const configuration = useMemo<AnyApiReferenceConfiguration>(
    () => ({
      content: activeSpec,
      ...createClientConfiguration(),
      agent: { disabled: true, hideAddApi: true },
      mcp: { disabled: true },
      hideClientButton: true,
      servers: activeSpec.servers,
      baseServerURL: activeServer,
      theme: "default",
      layout: "modern",
      darkMode: false,
      forceDarkModeState: "light",
      hideDarkModeToggle: true,
      hideSearch: false,
      hideModels: false,
      hideTestRequestButton: !interactive,
      persistAuth: false,
      showOperationId: false,
      showSidebar: true,
      showDeveloperTools: "never",
      customCss: String.raw`.introduction-section .section-content > .flex.gap-1\.5 { display: none; }`,
      defaultOpenFirstTag: true,
      defaultOpenAllTags: false,
      expandAllParameters: false,
      expandAllResponses: false,
      expandAllSchemaProperties: false,
      orderRequiredPropertiesFirst: true,
      documentDownloadType: "none",
      telemetry: false,
      withDefaultFonts: false,
    }),
    [activeServer, activeSpec, interactive],
  );

  function handleServerModeChange(event: ChangeEvent<HTMLSelectElement>) {
    const nextMode = event.target.value;
    setServerMode(nextMode);
    setCustomError("");

    if (nextMode !== "custom") {
      const selected = configuredServers.find((server) => server.url === nextMode);
      if (selected) setActiveServer(selected.url);
    }
  }

  function applyCustomServer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      setActiveServer(normalizeBaseUrl(customServer));
      setCustomError("");
    } catch (error) {
      setCustomError(error instanceof Error ? error.message : "Enter a valid http(s) base URL.");
    }
  }

  return (
    <div className="app-frame">
      <header className="site-header">
        <a className="brand" href="/" aria-label={`Hypercerts ${name} reference home`}>
          <img className="brand-logo" src="/brand/logo-horizontal.svg" alt="" />
          <span className="brand-api">
            <span className="brand-divider" aria-hidden="true">
              /
            </span>{" "}
            {name}
          </span>
        </a>
        <div className="header-actions">
          <div className="server-control">
            <label htmlFor="server-mode">{interactive ? "Request server" : "Example server"}</label>
            <Select id="server-mode" value={serverMode} onChange={handleServerModeChange}>
              {configuredServers.map((server, index) => (
                <option key={server.url} value={server.url}>
                  {server.label}
                  {index === 0 ? " · default" : ""}
                </option>
              ))}
              {interactive && <option value="custom">Custom base URL…</option>}
            </Select>
          </div>
          {serverMode === "custom" && (
            <form className="custom-server-form" onSubmit={applyCustomServer} noValidate>
              <label className="sr-only" htmlFor="custom-server">
                Custom base URL
              </label>
              <Input
                id="custom-server"
                type="url"
                value={customServer}
                onChange={(event) => setCustomServer(event.target.value)}
                placeholder="https://api.example.test"
                aria-invalid={Boolean(customError)}
                aria-describedby={customError ? "server-error" : undefined}
                autoComplete="url"
              />
              <Button type="submit">Use URL</Button>
              {customError && (
                <span id="server-error" className="server-error" role="alert">
                  {customError}
                </span>
              )}
            </form>
          )}
          <a className="download-link" href={guide}>
            {name} guide
          </a>
          <a className="download-link" href="/openapi.json" download={filename}>
            OpenAPI JSON <span aria-hidden="true">↓</span>
          </a>
        </div>
      </header>

      <main className="reference-main" aria-label={`Hypercerts ${name} endpoints`}>
        <ApiReferenceReact key={activeServer} configuration={configuration} />
      </main>
    </div>
  );
}
