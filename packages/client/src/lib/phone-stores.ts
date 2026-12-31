import type { Instance } from "../api/types";

/**
 * Where the phone apps are listed for everyone: the iPhone app on the App Store (public since 6 December 2026). Null
 * while a store doesn't list it: a link to an app still in testing opens "not found" for whoever taps it. The App
 * Store's is what a server that doesn't say (`IOS_APP_STORE_URL`, an older one) offers: screens read `phoneAppsOf`.
 */
export const PHONE_STORES: { appStore: string | null; googlePlay: string | null } = {
  appStore: "https://apps.apple.com/us/app/dougbot/id6834280635",
  googlePlay: null,
};

export interface PhoneApps {
  appStore: string | null;
  googlePlay: string | null;
  testflight: { url: string; code: string } | null;
  androidApk: string | null;
  /** The server turned the App Store's link off and offers no TestFlight either: no iPhone app to speak of. */
  noIphone: boolean;
  /** Nor an Android one: the phone's browser is the way in, and the screens say so. */
  none: boolean;
}

/** The phone apps this server offers. With no answer yet nor one to come (`instance` undefined), as an older server. */
export function phoneAppsOf(instance: Pick<Instance, "appStore" | "testflight" | "androidApk"> | undefined): PhoneApps {
  const said = instance?.appStore;
  const appStore = said === undefined ? PHONE_STORES.appStore : said;
  const { googlePlay } = PHONE_STORES;
  const testflight = instance?.testflight ?? null;
  const androidApk = instance?.androidApk ?? null;
  const noIphone = said === null && testflight === null;
  return {
    appStore,
    googlePlay,
    testflight,
    androidApk,
    noIphone,
    none: noIphone && androidApk === null && googlePlay === null,
  };
}
