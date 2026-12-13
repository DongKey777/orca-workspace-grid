const welcomeKey = "grid.live.welcome.v1";
const hidden = { show: false };

export function createWelcome(storage, { isBusy, remembered, secureStorage }) {
  let seen = false;
  let reservation;

  async function finish() {
    if (seen) return;
    seen = true;
    reservation = undefined;
    await storage.set(welcomeKey, true);
  }

  async function request(input, panel) {
    if (!panel || seen) return hidden;
    if (input?.action === "shown" || input?.action === "release") {
      if (reservation?.panel !== panel) return hidden;
      if (input.action === "shown") await finish();
      else reservation = undefined;
      return hidden;
    }
    if (input?.action !== "claim" || isBusy() || (reservation && reservation.until > Date.now()))
      return hidden;
    const claim = { panel, until: Date.now() + 15000 };
    reservation = claim;
    let offered = false;
    try {
      if ((await storage.get(welcomeKey)) === true) {
        seen = true;
        return hidden;
      }
      if (await remembered()) return hidden;
      const canSave = await secureStorage();
      if (seen || isBusy() || reservation !== claim || claim.until <= Date.now()) return hidden;
      offered = true;
      return { show: true, auto: process.platform === "darwin", canSave };
    } finally {
      if (!offered && reservation === claim) reservation = undefined;
    }
  }
  return { request, finish };
}
