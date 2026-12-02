import type { TFunction } from "i18next";
import type { ResearchEvent, ResearchWork } from "@/lib/kosmoxResearch";

export function newestEvent(work: ResearchWork): ResearchEvent | undefined {
  return [...work.events].sort((a, b) => b.at.localeCompare(a.at))[0];
}

export function eventLabel(event: ResearchEvent, t: TFunction<"pages">) {
  return t(`research.events.${event.kind}`);
}

export function statusLabel(work: ResearchWork, t: TFunction<"pages">) {
  return t(`research.statuses.${work.status}`);
}

export function observed(event: ResearchEvent) {
  return event.outcome || event.detail || event.focus || event.title;
}

// Only build a discussion prompt from a recorded Work, with its source alongside it.
export function discussion(work: ResearchWork, t: TFunction<"pages">) {
  const event = newestEvent(work);
  if (work.status !== "active") return null;
  if (event?.limitations)
    return {
      source: event.limitations,
      label: eventLabel(event, t),
      question: t("research.discussLimitation"),
    };
  if (event?.kind === "validation" && event.verdict === "failed")
    return {
      source: observed(event),
      label: eventLabel(event, t),
      question: t("research.failedQuestion", { check: event.title }),
    };
  if (event?.reason)
    return {
      source: event.reason,
      label: eventLabel(event, t),
      question: t("research.discussRevision"),
    };
  if (work.focus)
    return {
      source: work.focus,
      label: t("research.focus"),
      question: t("research.focusQuestion", { work: work.title }),
    };
  if (event)
    return {
      source: observed(event),
      label: eventLabel(event, t),
      question: t("research.discussObservation"),
    };
  return null;
}

export function dateLabel(value: string | number, locale: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? ""
    : new Intl.DateTimeFormat(locale, {
        month: "short",
        day: "numeric",
      }).format(date);
}
