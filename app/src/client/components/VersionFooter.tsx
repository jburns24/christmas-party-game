import React from "react";

interface VersionFooterProps {
  version?: string;
}

export const VersionFooter: React.FC<VersionFooterProps> = ({ version }) => {
  const displayVersion = version || (typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev");
  return (
    <footer className="version-footer">
      <span>Holiday Party Trivia</span>
      <span className="version-dot">·</span>
      <span>v{displayVersion}</span>
    </footer>
  );
};
