// The whole UI, shared by the Electron renderer (src/renderer.jsx) and the
// iPad entry point (src/ios/main.jsx). Platform differences live behind
// window.fishingApi and the components, not here.

import React, { useState, useEffect } from "react";
import { APIProvider } from "@vis.gl/react-google-maps";
import "@fontsource-variable/manrope";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./index.css";
import Sidebar from "./components/Sidebar.jsx";
import Dashboard from "./components/Dashboard.jsx";
import GearCatalog from "./components/GearCatalog.jsx";
import FishingTrips from "./components/FishingTrips.jsx";
import QuickLinks from "./components/QuickLinks.jsx";
import Settings from "./components/Settings.jsx";
import KnowledgeBase from "./components/knowledge/KnowledgeBase";
import Modal from "./components/Modal.jsx";
import ThemeToggle from "./components/ThemeToggle.jsx";
import LinkNotice from "./components/LinkNotice.jsx";
import { findGearByUrl } from "./shared/deeplink";
import { isEditing, useIsEditing } from "./shared/editing";
import { announceDataChanged } from "./shared/refresh";
import { IS_IOS } from "./shared/platform";
import AskPanel from "./components/ask/AskPanel";
import { focusFor, onDetailFocusChange } from "./components/ask/focus";

// Stored under a new key so old saved choices (the retired "theme" key) are
// ignored and everyone starts on Auto. Do not read or delete "theme".
const THEME_SETTING = "theme_mode";
const THEME_MODES = ['auto', 'light', 'dark'];
const DARK_QUERY = '(prefers-color-scheme: dark)';

const App = () => {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [shouldShowSmartAdd, setShouldShowSmartAdd] = useState(false);
  const [shouldShowManualForm, setShouldShowManualForm] = useState(false);
  const [selectedTripId, setSelectedTripId] = useState(null);
  const [mapsApiKey, setMapsApiKey] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [showFirstRun, setShowFirstRun] = useState(false);
  const [themeMode, setThemeMode] = useState('auto');
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(DARK_QUERY).matches);
  const [askOpen, setAskOpen] = useState(false);
  const [askFocus, setAskFocus] = useState(() => focusFor('dashboard'));
  // A bass-hub:// product link: the address to fill the gear form from, the
  // existing gear item to show instead, or one held back by an open form.
  const [productUrl, setProductUrl] = useState(null);
  const [openItemId, setOpenItemId] = useState(null);
  const [waitingLink, setWaitingLink] = useState(null);
  const formOpen = useIsEditing();

  const theme = themeMode === 'auto' ? (systemDark ? 'dark' : 'light') : themeMode;

  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const handleChange = (event) => setSystemDark(event.matches);
    media.addEventListener('change', handleChange);
    return () => media.removeEventListener('change', handleChange);
  }, []);

  // Ask AI starts from what's on screen: the tab, or the trip or topic open on it.
  useEffect(() => {
    setAskFocus(focusFor(activeTab));
    return onDetailFocusChange(() => setAskFocus(focusFor(activeTab)));
  }, [activeTab]);

  // The palette is switched by data-theme on <html>; index.css holds both.
  // On the iPad the status bar text must follow too, or iOS keeps the system
  // style and dims a light page behind white text. Loaded only there.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (IS_IOS) {
      import('@capacitor/status-bar')
        .then(({ StatusBar, Style }) => StatusBar.setStyle({ style: theme === 'light' ? Style.Light : Style.Dark }))
        .catch((err) => console.error('Failed to set status bar style:', err));
    }
  }, [theme]);

  useEffect(() => {
    (async () => {
      try {
        const saved = await window.fishingApi.getSetting(THEME_SETTING);
        if (THEME_MODES.includes(saved)) setThemeMode(saved);
      } catch (err) {
        console.error('Failed to load theme:', err);
      }
    })();
  }, []);

  const changeTheme = (next) => {
    if (!THEME_MODES.includes(next)) return;
    setThemeMode(next);
    window.fishingApi.updateSetting(THEME_SETTING, next).catch((err) => {
      console.error('Failed to save theme:', err);
    });
  };

  useEffect(() => {
    const fetchKey = async () => {
      try {
        const key = await window.fishingApi.getMapsApiKey();
        setMapsApiKey(key);
      } catch (err) {
        console.error('Failed to fetch maps key:', err);
      } finally {
        setIsLoading(false);
      }
    };
    fetchKey();
  }, []);

  // A sync merge changed the data: open screens reload their lists.
  useEffect(() => window.fishingApi.onDataChanged(announceDataChanged), []);

  // iPad only: a fresh install starts empty, so point at iCloud sync once
  // instead of leaving a blank app unexplained.
  useEffect(() => {
    if (!IS_IOS) return;
    (async () => {
      try {
        const [gear, trips, links, dismissed] = await Promise.all([
          window.fishingApi.getGear(),
          window.fishingApi.getTrips(),
          window.fishingApi.getLinks(),
          window.fishingApi.getSetting("first_run_dismissed"),
        ]);
        if (!dismissed && gear.length === 0 && trips.length === 0 && links.length === 0) {
          setShowFirstRun(true);
        }
      } catch (err) {
        console.error("First-run check failed:", err);
      }
    })();
  }, []);

  const dismissFirstRun = async (goToSettings) => {
    setShowFirstRun(false);
    try {
      await window.fishingApi.updateSetting("first_run_dismissed", "1");
    } catch (err) {
      console.error("Could not record first-run dismissal:", err);
    }
    if (goToSettings) setActiveTab("settings");
  };

  // Product links. The shell has already checked the address; here the link
  // either waits (a form is open) or goes to the gear screen, which shows the
  // item already saved for that page, or else a new wishlist form.
  const openProductLink = async (url) => {
    setWaitingLink(null);
    let existing;
    try {
      existing = findGearByUrl(await window.fishingApi.getGear(), url);
    } catch (err) {
      console.error('Product link: could not check the gear list:', err);
    }
    setActiveTab('gear');
    if (existing) setOpenItemId(existing.id);
    else setProductUrl(url);
  };

  useEffect(() => {
    const subscribe = window.fishingApi.onProductLink;
    if (!subscribe) return;
    return subscribe((url) => {
      if (isEditing()) setWaitingLink(url);
      else openProductLink(url);
    });
  }, []);

  const navigateToSmartAdd = () => {
    setActiveTab('gear');
    setShouldShowSmartAdd(true);
  };

  const navigateToTripDetail = (tripId) => {
    setSelectedTripId(tripId);
    setActiveTab('trips');
  };

  const renderContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return <Dashboard
          setActiveTab={setActiveTab}
          navigateToSmartAdd={navigateToSmartAdd}
          navigateToTripDetail={navigateToTripDetail}
        />;
      case 'gear':
        return <GearCatalog
          initialShowSmartAdd={shouldShowSmartAdd}
          onSmartAddHandled={() => setShouldShowSmartAdd(false)}
          initialUrl={productUrl}
          initialListType="Wishlist"
          onUrlHandled={() => setProductUrl(null)}
          initialItemId={openItemId}
          onItemHandled={() => setOpenItemId(null)}
          initialShowManualForm={shouldShowManualForm}
          onManualHandled={() => setShouldShowManualForm(false)}
        />;
      case 'trips':
        return <FishingTrips
          selectedTripId={selectedTripId}
          onTripSelectionHandled={() => setSelectedTripId(null)}
          mapsApiKey={mapsApiKey}
        />;
      case 'links':
        return <QuickLinks />;
      case 'knowledge':
        return <KnowledgeBase onOpenSettings={() => setActiveTab('settings')} />;
      case 'settings':
        return <Settings />;
      default:
        return <Dashboard
          setActiveTab={setActiveTab}
          navigateToSmartAdd={navigateToSmartAdd}
          navigateToTripDetail={navigateToTripDetail}
        />;
    }
  };

  if (isLoading) {
    return (
      <div className="loading-screen" style={{
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-color)',
        color: 'var(--text-main)'
      }}>
        <div style={{ textAlign: 'center' }}>
          <h2 style={{ marginBottom: '10px' }}>Bass Hub</h2>
          <p style={{ color: 'var(--text-dim)', fontSize: '0.9rem' }}>Preparing your tackle box...</p>
        </div>
      </div>
    );
  }

  const layout = (
    <div className="layout-container">
      <div className="titlebar-drag-region"></div>
      <Sidebar activeTab={activeTab} setActiveTab={setActiveTab} />
      <main className="main-content">
        <div className="scroll-area">
          <button
            className={`ask-launch ${askOpen ? 'active' : ''}`}
            onClick={() => setAskOpen((open) => !open)}
            aria-pressed={askOpen}
            title="Ask AI about your trips, gear and Knowledge Base"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
            </svg>
            Ask AI
          </button>
          <ThemeToggle mode={themeMode} onChange={changeTheme} />
          {renderContent()}
        </div>
      </main>
      {askOpen && (
        <AskPanel
          focus={askFocus}
          onClose={() => setAskOpen(false)}
          onOpenSettings={() => {
            setAskOpen(false);
            setActiveTab('settings');
          }}
        />
      )}

      {waitingLink && (
        <LinkNotice
          url={waitingLink}
          editing={formOpen}
          onOpen={() => openProductLink(waitingLink)}
          onDismiss={() => setWaitingLink(null)}
        />
      )}

      <Modal
        isOpen={showFirstRun}
        onClose={() => dismissFirstRun(false)}
        title="Bring your data over"
      >
        <p className="snapshot-summary">
          Bass Hub on the iPad starts empty. If your tackle box lives on the Mac,
          turn on <strong>iCloud Sync</strong> in Settings on both devices, and your
          gear, trips, links and Knowledge Base will fill in here by themselves.
        </p>
        <div className="modal-actions">
          <button className="btn-secondary" onClick={() => dismissFirstRun(false)}>
            Start fresh
          </button>
          <button className="btn-primary" onClick={() => dismissFirstRun(true)}>
            Go to Settings
          </button>
        </div>
      </Modal>
    </div>
  );

  if (mapsApiKey) {
    return (
      <APIProvider apiKey={mapsApiKey} solutionChannel="GMP_GCC_GOOGLEMESSAGES_V1">
        {layout}
      </APIProvider>
    );
  }

  return layout;
};

export default App;
