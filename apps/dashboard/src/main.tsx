import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { initPerfTier } from "./perf.js";
import "./styles.css";

const container = document.getElementById("root");
if (container === null) throw new Error("#root is missing from index.html");

// Before the first render: the perf tier marks the root and turns off the ambient background on
// low-end devices, so the decision has to be made before paint rather than after it.
initPerfTier();

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
