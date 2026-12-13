import { deserializeAddress } from "@meshsdk/core";
import { Address } from "@meshsdk/core-cst";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { api, type Me, session } from "./api";

// Browser wallet connection (CIP-30) and sign-in. The wallet's API object is
// passed straight to MeshJS's TxBuilder as the payer, so every transaction is
// signed in the wallet; Vawltline never sees keys.

export type Cip30Api = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUsedAddresses(): Promise<string[]>;
  getUtxos(): Promise<string[] | undefined>;
  signTx(tx: string, partial?: boolean): Promise<string>;
  signData(address: string, payload: string): Promise<{ signature: string; key: string }>;
  submitTx(tx: string): Promise<string>;
  getCollateral?(): Promise<string[] | undefined>;
};

type Injected = { name: string; icon: string; apiVersion?: string; enable(): Promise<Cip30Api>; isEnabled(): Promise<boolean> };

/** The CIP-30 injection point (typed here; MeshJS declares its own global type). */
const injectedWallets = (): Record<string, Injected | undefined> =>
  (window as unknown as { cardano?: Record<string, Injected | undefined> }).cardano ?? {};

export type WalletInfo = { id: string; name: string; icon: string };

const KNOWN = ["lace", "eternl", "nami", "typhoncip30", "yoroi", "gerowallet", "flint", "vespr", "begin"];
const LAST = "vawltline.wallet";

/**
 * A fresh API for the wallet in use. The site is already authorised, so this
 * opens no popup; if the wallet can't be re-enabled, `fallback` is used.
 */
export async function freshWalletApi(fallback: Cip30Api): Promise<Cip30Api> {
  const id = localStorage.getItem(LAST);
  const injected = id ? injectedWallets()[id] : undefined;
  if (!injected) return fallback;
  return Promise.race([
    injected.enable().catch(() => fallback),
    new Promise<Cip30Api>((r) => setTimeout(() => r(fallback), 20_000)),
  ]);
}

export function installedWallets(): WalletInfo[] {
  const c = injectedWallets();
  const ids = [...new Set([...KNOWN, ...Object.keys(c)])];
  return ids
    .filter((id) => {
      const w = c[id];
      return w && typeof w.enable === "function" && typeof w.name === "string";
    })
    .map((id) => ({ id, name: c[id]!.name, icon: c[id]!.icon }));
}

const hexToBech32 = (hex: string) => Address.fromBytes(hex as never).toBech32();

type WalletState = {
  wallets: WalletInfo[];
  walletId: string | null;
  api: Cip30Api | null;
  address: string | null;
  /** The address's payment key hash: how the vault names the trader and funder. */
  keyHash: string | null;
  networkId: number | null;
  wrongNetwork: boolean;
  me: Me | null;
  signedIn: boolean;
  connecting: boolean;
  error: string | null;
  connect(id: string): Promise<void>;
  signIn(): Promise<void>;
  disconnect(): void;
  refreshMe(): Promise<void>;
  recheckNetwork(): Promise<void>;
};

const Ctx = createContext<WalletState | null>(null);

export function WalletProvider({ children, expectedNetworkId = 0 }: { children: ReactNode; expectedNetworkId?: number }) {
  const [wallets, setWallets] = useState<WalletInfo[]>([]);
  const [walletId, setWalletId] = useState<string | null>(null);
  const [walletApi, setApi] = useState<Cip30Api | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [networkId, setNetworkId] = useState<number | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshMe = useCallback(async () => {
    if (!session.get()) {
      setMe(null);
      return;
    }
    try {
      setMe(await api<Me>("/me"));
    } catch {
      setMe(null);
    }
  }, []);

  const connect = useCallback(
    async (id: string) => {
      setConnecting(true);
      setError(null);
      try {
        const injected = injectedWallets()[id];
        if (!injected) throw new Error("That wallet isn't installed in this browser.");
        const a = await injected.enable();
        const net = await a.getNetworkId();
        const addr = hexToBech32(await a.getChangeAddress());
        setApi(a);
        setWalletId(id);
        setNetworkId(net);
        setAddress(addr);
        localStorage.setItem(LAST, id);
        const current = session.get() ? await api<Me>("/me").catch(() => null) : null;
        if (current && current.address !== addr) {
          session.clear();
          setMe(null);
        } else {
          setMe(current);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "The wallet refused to connect.");
        throw err;
      } finally {
        setConnecting(false);
      }
    },
    [],
  );

  const signIn = useCallback(async () => {
    if (!walletApi || !address) throw new Error("Connect a wallet first.");
    const { nonce } = await api<{ nonce: string }>("/auth/nonce", { body: { address } });
    const addrHex = await walletApi.getChangeAddress();
    const sig = await walletApi.signData(addrHex, nonce);
    const { token } = await api<{ token: string }>("/auth/verify", { body: { address, ...sig } });
    session.set(token);
    await refreshMe();
  }, [walletApi, address, refreshMe]);

  const disconnect = useCallback(() => {
    if (session.get()) void api("/auth/logout", { method: "POST", body: {} }).catch(() => {});
    session.clear();
    localStorage.removeItem(LAST);
    setApi(null);
    setWalletId(null);
    setAddress(null);
    setNetworkId(null);
    setMe(null);
  }, []);

  const recheckNetwork = useCallback(async () => {
    if (walletApi) setNetworkId(await walletApi.getNetworkId());
  }, [walletApi]);

  // Wallet extensions inject themselves shortly after load.
  useEffect(() => {
    // Some (e.g. Lace) take a few seconds, and one may be installed while the page is open,
    // so keep looking: fast at first, then once a second.
    const scan = () =>
      setWallets((prev) => {
        const now = installedWallets();
        return now.length === prev.length && now.every((w, i) => w.id === prev[i]?.id) ? prev : now;
      });
    scan();
    const fast = setTimeout(scan, 300);
    const poll = setInterval(scan, 1000);
    window.addEventListener("focus", scan);
    return () => {
      clearTimeout(fast);
      clearInterval(poll);
      window.removeEventListener("focus", scan);
    };
  }, []);

  // Reconnect the wallet used last time once it has injected itself (it may appear
  // seconds after load). Only if the site is still authorised, so no popup appears.
  const restoring = useRef(false);
  useEffect(() => {
    const last = localStorage.getItem(LAST);
    if (restoring.current || walletId || !last || !wallets.some((w) => w.id === last)) return;
    restoring.current = true;
    void injectedWallets()[last]
      ?.isEnabled()
      .then((on) => (on ? connect(last) : undefined))
      .catch(() => {});
  }, [wallets, walletId, connect]);

  const value = useMemo<WalletState>(
    () => ({
      wallets,
      walletId,
      api: walletApi,
      address,
      keyHash: address ? deserializeAddress(address).pubKeyHash || null : null,
      networkId,
      wrongNetwork: networkId !== null && networkId !== expectedNetworkId,
      me,
      signedIn: me !== null,
      connecting,
      error,
      connect,
      signIn,
      disconnect,
      refreshMe,
      recheckNetwork,
    }),
    [wallets, walletId, walletApi, address, networkId, expectedNetworkId, me, connecting, error, connect, signIn, disconnect, refreshMe, recheckNetwork],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
