import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRuntimeStore } from "@/lib/runtime";
import { renderAt } from "@/test/render";

describe("retired sample sessions", () => {
  it("has no built-in sessions in an empty account, including at an old sample URL", async () => {
    useRuntimeStore.setState({ sessions: [], projects: [] });
    renderAt("/example/lit-review");
    expect(await screen.findByText("404 — Not found")).toBeInTheDocument();
    const rail = within(screen.getByRole("complementary"));
    expect(rail.queryByText("Cross-species scRNA-seq Integration")).not.toBeInTheDocument();
    expect(rail.queryByText("SCVI Hyperparameter Screen")).not.toBeInTheDocument();
    expect(rail.queryByText("Cross-species atlas figure")).not.toBeInTheDocument();
  });

  it("keeps a real conversation even when its id and name match a retired sample", async () => {
    useRuntimeStore.setState({
      sessions: [{ id: "figure-canvas", title: "Cross-species atlas figure" }],
      projects: [],
    });
    renderAt("/files");
    const rail = within(await screen.findByRole("complementary"));
    expect(rail.getByText("Cross-species atlas figure").closest("a")).toHaveAttribute(
      "href", "/live/figure-canvas",
    );
  });
});
