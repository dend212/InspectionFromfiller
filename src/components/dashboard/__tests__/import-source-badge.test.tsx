import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ImportSourceBadge, importSourceName } from "../import-source-badge";

describe("ImportSourceBadge", () => {
  it("teal FieldCall", () => {
    render(<ImportSourceBadge source="fieldcall" />);
    expect(screen.getByText("FieldCall").className).toMatch(/bg-teal-600.*text-white/);
  });
  it("amber Workiz", () => {
    render(<ImportSourceBadge source="workiz" />);
    expect(screen.getByText("Workiz")).toBeInTheDocument();
    expect(screen.getByText("Workiz").className).toMatch(/status-warning/);
  });
  it("nothing for a hand-made inspection", () => {
    const { container } = render(<ImportSourceBadge source={null} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("names", () => {
    expect(importSourceName("fieldcall")).toBe("FieldCall");
    expect(importSourceName("workiz")).toBe("Workiz");
  });
});
