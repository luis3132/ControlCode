import {
  previewAddMock, previewClearMocks, previewCookies, previewForgetSite, previewListMocks,
  type CookieReport, type Mock,
} from "./ipc";
import { deletePageCookies, pageCookies } from "./native/ipc";
import { addNativeMock, clearNativeMocks, nativeMocks } from "./native/pageScript";
import type { PageChannel } from "./pageChannel";

/**
 * Lo del sitio que la página no puede contestar sola: las cookies que no ve, olvidarlo, y las
 * respuestas simuladas. Con el proxy lo sabe él; en una página nativa, el motor. El panel de
 * debug y los agentes usan esto sin saber cuál es.
 */
export interface Site {
  cookies: () => Promise<CookieReport | null>;
  deleteCookie: (name: string, path?: string) => Promise<void>;
  forget: () => Promise<void>;
  mocks: {
    add: (mock: Partial<Mock> & { url: string }) => Promise<void>;
    list: () => Promise<Mock[]>;
    clear: (id?: string) => Promise<number>;
  };
}

async function clearStorage(channel: PageChannel): Promise<void> {
  await channel.run({ op: "storage", action: "clear", area: "local" });
  await channel.run({ op: "storage", action: "clear", area: "session" });
}

export function proxySite(origin: string, channel: PageChannel): Site {
  return {
    cookies: () => previewCookies(origin),
    deleteCookie: async (name, path) => { await channel.run({ op: "cookies", action: "delete", name, path }); },
    forget: async () => {
      await previewForgetSite(origin);
      await clearStorage(channel);
    },
    mocks: {
      add: async (mock) => { await previewAddMock(origin, mock); },
      list: () => previewListMocks(origin),
      clear: (id) => previewClearMocks(origin, id),
    },
  };
}

export function nativeSite(viewId: string, url: () => string, script: string, channel: PageChannel): Site {
  return {
    cookies: async () => {
      const at = Date.now();
      const here = url();
      const found = await pageCookies(viewId, here);
      return {
        set: found.map((c) => ({ ...c, sameSite: null, url: here, at })),
        // El motor ya contesta solo las que le mandaría a esta dirección.
        sent: { url: here, at, cookies: found.map(({ name, value }) => ({ name, value })) },
      };
    },
    deleteCookie: (name) => deletePageCookies(viewId, url(), name),
    forget: async () => {
      await deletePageCookies(viewId, url());
      await clearStorage(channel);
    },
    mocks: {
      add: (mock) => addNativeMock(viewId, script, mock),
      list: async () => nativeMocks(viewId),
      clear: (id) => clearNativeMocks(viewId, script, id),
    },
  };
}
