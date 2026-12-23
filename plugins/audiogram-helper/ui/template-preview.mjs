import { App } from "@modelcontextprotocol/ext-apps";
import { renderTemplates } from "./template-view.mjs";
/** @type {App & { onerror?: (error: Error) => void }} */
const app = new App(
  { name: "Audiogram template previews", version: "1.0.0" },
  {},
);
const status = document.getElementById("status");
app.ontoolresult = (result) =>
  renderTemplates(document, result.structuredContent, (url) =>
    app.openLink({ url }),
  );
app.onerror = () => {
  if (status)
    status.textContent =
      "The preview connection failed. Use the preview link in the conversation.";
};
app.connect().catch(() => {
  if (status)
    status.textContent =
      "Could not connect to ChatGPT. Use the preview link in the conversation.";
});
