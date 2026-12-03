import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TrayMenuPage } from "./TrayMenuPage";
import { BlockOverlay } from "../../lockdown/components/BlockOverlay";

describe("Hidden overlay idle behavior", () => {
  it("exports TrayMenuPage function component and renders empty when hidden at boot", () => {
    expect(typeof TrayMenuPage).toBe("function");
    expect(renderToStaticMarkup(createElement(TrayMenuPage))).toBe("");
  });

  it("exports BlockOverlay and renders empty when no block event is active", () => {
    expect(typeof BlockOverlay).toBe("function");
    expect(renderToStaticMarkup(createElement(BlockOverlay))).toBe("");
  });

  it("wires Tauri visibility events cleanly between Rust tray/main handlers and UI", () => {
    const libRs = fs.readFileSync(
      path.resolve(__dirname, "../../../../src-tauri/src/lib.rs"),
      "utf-8"
    );
    expect(libRs).toContain('"tray-menu-visibility"');
    expect(libRs).toContain('"window-visibility"');

    const trayCss = fs.readFileSync(
      path.resolve(__dirname, "./TrayMenuPage.css"),
      "utf-8"
    );
    expect(trayCss).not.toContain("background-position:");
  });
});
