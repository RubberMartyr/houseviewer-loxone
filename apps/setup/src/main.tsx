import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import type { SetupProps } from "./App";
import "./style.css";

declare global {
  interface Window {
    HOUSEVIEWER_LOXONE_SETUP?: SetupProps;
  }
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App {...window.HOUSEVIEWER_LOXONE_SETUP} />
  </React.StrictMode>,
);
