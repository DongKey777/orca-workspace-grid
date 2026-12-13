import { connectionDialog } from "./connection";

export function offerStreamWelcome(eligible: () => boolean) {
  let checked = false;
  const ready = () =>
    eligible() && !document.activeElement?.matches("textarea,input,[contenteditable=true]");
  return async () => {
    if (checked || !ready()) return;
    checked = true;
    try {
      const offer = await orca.plugin.request("grid.welcome", { action: "claim" });
      if (!offer.show) return;
      const shown = ready() && connectionDialog(offer);
      if (!shown && document.hidden) checked = false;
      await orca.plugin.request("grid.welcome", { action: shown ? "shown" : "release" });
    } catch {}
  };
}
