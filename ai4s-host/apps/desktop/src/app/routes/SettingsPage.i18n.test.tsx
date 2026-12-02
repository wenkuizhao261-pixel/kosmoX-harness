import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderAt } from "@/test/render";
import { render } from "@testing-library/react";
import { ThemeProvider } from "@/app/providers/ThemeProvider";
import { initialTypography, useUiStore } from "@/lib/store";
import { useRuntimeStore } from "@/lib/runtime";
import { shippedLocales } from "@/i18n/config";

describe("Settings language selector", () => {
  it("shows a Language select with one option per shipped locale", async () => {
    renderAt("/settings/appearance");
    const select = await screen.findByRole("combobox", { name: "Language" });
    expect(within(select).getAllByRole("option")).toHaveLength(shippedLocales().length);
  });

  it("updates the store locale on change", async () => {
    renderAt("/settings/appearance");
    const select = await screen.findByRole("combobox", { name: "Language" });
    await userEvent.selectOptions(select, "ja");
    expect(useUiStore.getState().locale).toBe("ja");
    useUiStore.getState().setLocale("en");
  });
});

describe("Appearance typeface", () => {
  it("applies the chosen preset and restores it independently of the conversation size", async () => {
    render(<ThemeProvider>{null}</ThemeProvider>);
    renderAt("/settings/appearance");
    const control = await screen.findByRole("combobox", {name: "Typeface"});
    const size = useUiStore.getState().contentFontSize;
    const previous = useUiStore.getState().typography;
    const user = userEvent.setup();
    await user.selectOptions(control, "serif");
    expect(control).toHaveValue("serif");
    expect(document.documentElement.dataset.typography).toBe("serif");
    expect(initialTypography()).toBe("serif");
    expect(useUiStore.getState().contentFontSize).toBe(size);
    await user.selectOptions(control, previous);
  });
});

describe("Settings page strings (i18n)", () => {
  it("opens on General, switches categories in place and links back to research", async () => {
    renderAt("/settings");
    const rail = within(await screen.findByTestId("settings-categories"));
    expect(rail.getByRole("link", {name: "General"})).toHaveAttribute("aria-current", "page");
    expect(rail.getByRole("link", {name: "Back to app"})).toHaveAttribute("href", "/");
    expect(await screen.findByRole("heading", { level: 1, name: "General" })).toBeInTheDocument();
    expect(screen.getByRole("heading", {level: 2, name: "Workspace"})).toBeInTheDocument();
    expect(screen.getByText("available in the desktop app")).toBeInTheDocument();
    await userEvent.click(rail.getByRole("link", { name: "Appearance" }));
    expect(await screen.findByRole("heading", {level: 1, name: "Appearance"})).toBeInTheDocument();
    expect(screen.getByRole("combobox", {name: "Language"})).toBeVisible();
    expect(within(screen.getByTestId("settings-categories")).getByRole("link", {name: "Appearance"})).toHaveAttribute("aria-current", "page");
  });

  it("renders each section's own title and disconnected-runtime prompt", async () => {
    // An old link still lands: Runtime is now Network.
    const network = renderAt("/settings/runtime");
    expect(await screen.findByRole("heading", { level: 1, name: "Network" })).toBeInTheDocument();
    network.unmount();

    const connectors = renderAt("/settings/connectors");
    expect(await screen.findByText("MCP servers")).toBeInTheDocument();
    expect(screen.getByText("Connect the runtime to configure MCP servers.")).toBeInTheDocument();
    connectors.unmount();

    renderAt("/settings/agents");
    expect(await screen.findByText("Connect the runtime to configure models.")).toBeInTheDocument();
  });

  it("shows auto-review: OpenCode backs the app whichever agent a conversation runs on", async () => {
    const view = renderAt("/settings/general");
    expect(
      await screen.findByRole("switch", { name: "Review after every turn that changes files" }),
    ).toBeInTheDocument();
    view.unmount();
  });

  it("renders separate model browsing and provider management surfaces when connected", async () => {
    const original = useRuntimeStore.getState();
    let view: ReturnType<typeof renderAt> | undefined;
    try {
      useRuntimeStore.setState({ status: "ready", defaultModel: null });
      view = renderAt("/settings/agents");
      // No client behind this render: the Models card sits in its loading
      // state while the separate Providers card is already on screen.
      expect(await screen.findByText("Loading the model catalog…")).toBeInTheDocument();
      expect(screen.getByRole("heading", { level: 2, name: "OpenCode providers" })).toBeInTheDocument();
      // The Providers card shows its content outright — adding a provider is
      // the common task here and used to sit behind a "Manage" click.
      expect(screen.queryByRole("button", { name: "Manage" })).not.toBeInTheDocument();
    } finally {
      view?.unmount();
      useRuntimeStore.setState({ status: original.status, defaultModel: original.defaultModel });
    }
  });
});
