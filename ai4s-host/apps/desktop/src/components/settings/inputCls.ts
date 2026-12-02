import { cn } from "@/lib/cn";
import sheets from "./SettingsControls.module.css";

/** Inputs share the board toolbar line, fill, radius and keyboard focus. */
export const inputCls = (extra = "") =>
  cn(
    sheets.input, "px-3 outline-none",
    extra,
  );

/** Full-width <select>: same well, with our own chevron (not the metallic
 *  system chrome). */
export const selectCls = (extra = "") => cn(inputCls(extra), "select-chrome");

/** Compact dropdown for short values alongside a setting. */
export const chipCls = (extra = "") =>
  cn(
    sheets.chip, "pl-2.5 select-chrome",
    extra,
  );

/** A plain action button on a settings Row: the same soft well as an input,
 *  no chevron (that is what tells a dropdown apart). */
export const buttonCls = (extra = "") =>
  cn(
    sheets.action, "inline-flex shrink-0 items-center px-3",
    extra,
  );
