import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";

import { App } from "./App";
import { ToastProvider } from "./components/toast";
import { TxProvider } from "./components/tx";
import { WalletProvider } from "./lib/wallet";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <WalletProvider expectedNetworkId={0}>
          <TxProvider>
            <App />
          </TxProvider>
        </WalletProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>,
);
