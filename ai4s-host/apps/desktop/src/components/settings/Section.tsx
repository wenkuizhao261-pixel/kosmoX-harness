import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import sheets from "./SettingsControls.module.css";

/** Use the board sheet's surface and typography for each preference group. */
export function Section({
  title,
  hint,
  action,
  flush = false,
  children,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={sheets.section} data-canvas-settings-sheet="">
      <header className={sheets.header}>
        <div className="min-w-0 flex-1">
          <h2 className={sheets.title}>{title}</h2>
          {hint && <p className={sheets.description}>{hint}</p>}
        </div>
        {action}
      </header>
      <div
        className={cn(
          sheets.body, !flush && sheets.padded,
        )}
      >
        {children}
      </div>
    </section>
  );
}

/** One settings row: title + description on the left, the control on the right.
 *  On phone-width viewports the control drops BELOW the text instead of beside
 *  it — a wide control would otherwise squeeze the title to zero width and CJK
 *  text renders one character per line. */
export function Row({
  title,
  hint,
  control,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={sheets.row}>
      <div className="flex flex-col items-start gap-2.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 sm:flex-1">
          <div className={sheets.rowTitle}>{title}</div>
          {hint && <div className={sheets.description}>{hint}</div>}
        </div>
        {control}
      </div>
      {children}
    </div>
  );
}

/** Match the board switch, including its focus ring and 36 × 20 track. */
export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={sheets.switcher}
      data-canvas-control="switch"
    >
      <span aria-hidden="true"/>
    </button>
  );
}
