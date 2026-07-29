export const APP_VIEWS = [
  "today",
  "readiness",
  "plan",
  "upload",
  "profile",
] as const;

export type AppView = typeof APP_VIEWS[number];

const appViewSet = new Set<string>(APP_VIEWS);

export function appViewFromHref(href: string): AppView {
  const value = new URL(href).searchParams.get("view");
  return value && appViewSet.has(value) ? value as AppView : "today";
}

export function hrefForAppView(href: string, view: AppView) {
  const url = new URL(href);
  url.searchParams.set("view", view);
  return `${url.pathname}${url.search}${url.hash}`;
}

export type StravaCallbackResult = "connected" | "denied" | "error";

export function stravaCallbackFromHref(href: string): StravaCallbackResult | null {
  const value = new URL(href).searchParams.get("strava");
  if (!value) return null;
  if (value === "connected" || value === "denied") return value;
  return "error";
}

export function hrefWithoutStravaCallback(href: string) {
  const url = new URL(href);
  url.searchParams.delete("strava");
  url.searchParams.delete("strava_error");
  return `${url.pathname}${url.search}${url.hash}`;
}
