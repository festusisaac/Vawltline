import { Route, Routes } from "react-router-dom";

import { AppLayout } from "./components/Shell";
import { ApplicationsPage } from "./pages/Applications";
import { BreakPage } from "./pages/Break";
import { ConnectPage } from "./pages/Connect";
import { CreatePage } from "./pages/Create";
import { HelpPage, NotFoundPage, TermsPage } from "./pages/Docs";
import { InboxPage } from "./pages/Inbox";
import { LandingPage } from "./pages/Landing";
import { MarketplacePage } from "./pages/Marketplace";
import { OfferNewPage } from "./pages/OfferNew";
import { PayoutsPage } from "./pages/Payouts";
import { ProfilePage } from "./pages/Profile";
import { SettingsPage } from "./pages/Settings";
import { VaultPage } from "./pages/Vault";
import { VaultsPage } from "./pages/Vaults";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/connect" element={<ConnectPage />} />
      <Route element={<AppLayout />}>
        <Route path="/vaults" element={<VaultsPage />} />
        <Route path="/vaults/:name" element={<VaultPage />} />
        <Route path="/create" element={<CreatePage />} />
        <Route path="/break" element={<BreakPage />} />
        <Route path="/payouts" element={<PayoutsPage />} />
        <Route path="/marketplace" element={<MarketplacePage />} />
        <Route path="/offers/new" element={<OfferNewPage />} />
        <Route path="/applications" element={<ApplicationsPage />} />
        <Route path="/inbox" element={<InboxPage />} />
        <Route path="/profile/:id" element={<ProfilePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/help" element={<HelpPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
