import generatedSpec from "../../openapi.json";
import { Explorer } from "./Explorer";
import { PRESENTATION_DESCRIPTION, parseHappyviewServers } from "./presentation.mjs";

const servers = parseHappyviewServers(import.meta.env.VITE_HAPPYVIEW_SERVERS);

export function App() {
  return (
    <Explorer
      spec={generatedSpec}
      servers={servers}
      name="API"
      guide="https://docs.hypercerts.org/reference/services/hypercerts-api"
      filename="hypercerts-api-openapi.json"
      introduction={PRESENTATION_DESCRIPTION}
      interactive
    />
  );
}
