import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { WINDOWS } from "./platform";
import "./styles.css";

document.documentElement.classList.toggle("windows", WINDOWS);
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
