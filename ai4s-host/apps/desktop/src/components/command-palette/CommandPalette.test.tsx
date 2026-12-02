import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@/lib/store";
import { renderAt } from "@/test/render";

describe("CommandPalette", () => {
  beforeEach(() => useUiStore.setState({ paletteOpen: false }));

  it("opens on Cmd/Ctrl+K and filters actions", async () => {
    const user = userEvent.setup();
    renderAt("/skills");

    expect(screen.queryByPlaceholderText("Find an action…")).not.toBeInTheDocument();

    await user.keyboard("{Meta>}k{/Meta}");
    const input = await screen.findByPlaceholderText("Find an action…");
    expect(input).toBeInTheDocument();

    await user.type(input, "sources");
    expect(screen.getByText("Review report sources")).toBeInTheDocument();
    expect(screen.queryByText("Open notebooks")).not.toBeInTheDocument();
  });
});
