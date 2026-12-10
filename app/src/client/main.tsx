import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { HostView } from "./views/HostView.js";
import { PhoneView } from "./views/PhoneView.js";

const App: React.FC = () => {
  const path = window.location.pathname.toLowerCase();
  if (path === "/host" || path.startsWith("/host/")) {
    return <HostView />;
  }
  return <PhoneView />;
};

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
