import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CANONICAL_ALLERGENS,
  CITIES,
  DIETS,
  type Edit,
  type Profile
} from '../../contracts/src/index.js';
import { ApiClientError, WebApiClient } from './api.js';
import {
  applyOrderSseEvent,
  applyTurnEvents,
  createInitialWebState,
  formatInr,
  getApprovalButtonLabel,
  isApprovalActionEnabled,
  type WebConversationState
} from './state.js';

const CONV_STORAGE_KEY = 'twiggy_conversation_id';

function readStoredConversationId(): string | null {
  try {
    return window.sessionStorage.getItem(CONV_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredConversationId(id: string | null): void {
  try {
    if (id === null) {
      window.sessionStorage.removeItem(CONV_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(CONV_STORAGE_KEY, id);
    }
  } catch {
    // Ignore storage unavailability in restricted browser contexts
  }
}

const EXAMPLE_PROMPTS = [
  'veg food under ₹300',
  'Jain khana, dairy nahi',
  'spicy veg dinner in 30 minutes, no peanuts'
];

function makeClientTurnKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ui-${crypto.randomUUID()}`;
  }
  return `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  return Array.from(nodes);
}

export function App(): React.ReactElement {
  const api = useMemo(() => new WebApiClient(), []);

  const [authPhase, setAuthPhase] = useState<'login' | 'onboarding' | 'ready'>('login');
  const [authMode, setAuthMode] = useState<'local' | 'supabase'>('local');
  const [supabaseConfig, setSupabaseConfig] = useState<{ url: string; anonKey: string } | null>(null);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [emailAuthAction, setEmailAuthAction] = useState<'signin' | 'signup'>('signin');
  const [providerToken, setProviderToken] = useState('provider-jwt:diner-1');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [showProfileEdit, setShowProfileEdit] = useState(false);

  // Onboarding / Profile form fields
  const [city, setCity] = useState<Profile['city']>('Bengaluru');
  const [diet, setDiet] = useState<Profile['diet']>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budgetInput, setBudgetInput] = useState('500');
  const [addressLabel, setAddressLabel] = useState('');
  const [latInput, setLatInput] = useState('12.9716');
  const [lngInput, setLngInput] = useState('77.5946');

  // Conversation & UI state
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [uiState, setUiState] = useState<WebConversationState>(createInitialWebState);
  const [draftText, setDraftText] = useState('');
  const [busy, setBusy] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [approvalDismissedForId, setApprovalDismissedForId] = useState<string | null>(null);
  const [liveAnnouncement, setLiveAnnouncement] = useState('');
  const [errorAnnouncement, setErrorAnnouncement] = useState('');

  // Accessibility refs
  const modalRef = useRef<HTMLDivElement | null>(null);
  const modalHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const lastTriggerRef = useRef<HTMLElement | null>(null);

  const activeQuestion = uiState.pendingQuestion;
  const approvalDialogVisible =
    activeQuestion !== null && approvalDismissedForId !== activeQuestion.question_id;

  // Acknowledge displayed question ONLY once modal is rendered and visible
  useEffect(() => {
    if (!conversationId || !approvalDialogVisible || !activeQuestion) return;
    if (uiState.displayedQuestionId === activeQuestion.question_id) return;

    let cancelled = false;
    void api
      .acknowledgeDisplayed(conversationId, activeQuestion.question_id)
      .then((res) => {
        if (!cancelled && res.displayed) {
          setUiState((prev) => ({
            ...prev,
            displayedQuestionId: activeQuestion.question_id
          }));
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Unable to confirm question display';
          setErrorAnnouncement(msg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [api, conversationId, approvalDialogVisible, activeQuestion, uiState.displayedQuestionId]);

  // Focus neutral heading when approval or mobile cart dialog opens, trap Tab & handle Escape
  useEffect(() => {
    const isModalOpen = approvalDialogVisible || mobileCartOpen || showProfileEdit;
    if (!isModalOpen) return;

    lastTriggerRef.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      modalHeadingRef.current?.focus();
    });

    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (approvalDialogVisible && activeQuestion) {
          setApprovalDismissedForId(activeQuestion.question_id);
        } else if (mobileCartOpen) {
          setMobileCartOpen(false);
        } else if (showProfileEdit) {
          setShowProfileEdit(false);
        }
        lastTriggerRef.current?.focus();
        return;
      }

      if (e.key === 'Tab' && modalRef.current) {
        const focusables = getFocusableElements(modalRef.current);
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [approvalDialogVisible, mobileCartOpen, showProfileEdit, activeQuestion]);

  // Subscribe to Order SSE when an order is placed
  const trackedOrderId = uiState.trackedOrder?.order.order_id;
  const trackedOrderStatus = uiState.trackedOrder?.order.status;
  useEffect(() => {
    if (!trackedOrderId) return;
    if (trackedOrderStatus === 'DELIVERED' || trackedOrderStatus === 'CANCELLED') return;

    const unsubscribe = api.subscribeOrderEvents(
      trackedOrderId,
      (evt) => {
        setUiState((prev) => {
          if (prev.trackedOrder?.order.order_id !== trackedOrderId || evt.data.order_id !== trackedOrderId) return prev;
          const nextTracked = applyOrderSseEvent(prev.trackedOrder, evt);
          return { ...prev, trackedOrder: nextTracked };
        });
        setLiveAnnouncement(`Order ${trackedOrderId} status: ${evt.data.status}`);
      },
      () => {
        // Polling fallback happens via TRACK action if needed
      }
    );

    return unsubscribe;
  }, [api, trackedOrderId, trackedOrderStatus]);

  const syncFormFromProfile = (prof: Profile): void => {
    setCity(prof.city);
    setDiet(prof.diet);
    setAllergens([...prof.allergens]);
    setBudgetInput(String(prof.budget ?? 500));
    if (prof.address) {
      setAddressLabel(prof.address.label);
      setLatInput(String(prof.address.lat));
      setLngInput(String(prof.address.lng));
    }
  };

  const loadAfterAuth = async (): Promise<void> => {
    try {
      const prof = await api.getProfile();
      setProfile(prof);
      syncFormFromProfile(prof);

      const storedConvId = readStoredConversationId();
      if (storedConvId) {
        try {
          const snapshot = await api.getConversation(storedConvId);
          setConversationId(storedConvId);
          setUiState((prev) => ({
            ...prev,
            cart: snapshot.cart,
            pendingQuestion: snapshot.pending_question ?? null,
            displayedQuestionId: null,
            checkoutState: snapshot.checkout?.state ?? null,
            trackedOrder:
              snapshot.checkout?.state === 'PLACED'
                ? applyOrderSseEvent(prev.trackedOrder, {
                    event: 'snapshot',
                    data: snapshot.checkout.order
                  })
                : prev.trackedOrder
          }));
          if (snapshot.pending_question) {
            setApprovalDismissedForId(null);
          }
          setAuthPhase('ready');
          return;
        } catch {
          writeStoredConversationId(null);
        }
      }

      const conv = await api.createConversation();
      writeStoredConversationId(conv.conversation_id);
      setConversationId(conv.conversation_id);
      const snapshot = await api.getConversation(conv.conversation_id);
      setUiState((prev) => ({ ...prev, cart: snapshot.cart }));
      setAuthPhase('ready');
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'PROFILE_REQUIRED') {
        setAuthPhase('onboarding');
      } else {
        setErrorAnnouncement(err instanceof Error ? err.message : 'Sign-in failed');
      }
    }
  };

  // Recover existing browser session cookie + load public auth mode on mount/reload
  useEffect(() => {
    let cancelled = false;
    void api
      .getAuthConfig()
      .then((cfg) => {
        if (cancelled) return;
        setAuthMode(cfg.mode);
        if (cfg.mode === 'supabase' && cfg.supabaseUrl && cfg.supabaseAnonKey) {
          setSupabaseConfig({ url: cfg.supabaseUrl, anonKey: cfg.supabaseAnonKey });
        } else {
          setSupabaseConfig(null);
        }
      })
      .catch(() => {
        // Default safely to local token view if config endpoint unavailable
      });

    void api.checkSession().then((authenticated) => {
      if (!cancelled && authenticated) {
        void loadAfterAuth();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const handleLoginSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setErrorAnnouncement('');
    setBusy(true);
    try {
      await api.exchangeSession(providerToken);
      await loadAfterAuth();
    } catch (err) {
      setErrorAnnouncement(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailLoginSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!supabaseConfig) return;
    setErrorAnnouncement('');
    setBusy(true);
    try {
      await api.authenticateSupabaseEmail({
        supabaseUrl: supabaseConfig.url,
        supabaseAnonKey: supabaseConfig.anonKey,
        email: emailInput.trim(),
        password: passwordInput,
        action: emailAuthAction
      });
      await loadAfterAuth();
    } catch (err) {
      setErrorAnnouncement(err instanceof Error ? err.message : 'Email authentication failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoLogin = async (): Promise<void> => {
    setErrorAnnouncement('');
    setBusy(true);
    try {
      await api.startDemoSession();
      await loadAfterAuth();
    } catch (err) {
      setErrorAnnouncement(err instanceof Error ? err.message : 'Demo sign-in failed');
    } finally {
      setBusy(false);
    }
  };

  const handleProfileSave = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setErrorAnnouncement('');
    setBusy(true);
    try {
      const parsedBudget = Number(budgetInput);
      const parsedLat = Number(latInput);
      const parsedLng = Number(lngInput);
      const updated = await api.putProfile({
        city,
        diet,
        allergens,
        budget: Number.isFinite(parsedBudget) ? parsedBudget : 500,
        address: {
          label: addressLabel.trim() || `${city} Pin`,
          lat: parsedLat,
          lng: parsedLng
        },
        ...(profile ? { expected_profile_rev: profile.profile_rev } : {})
      });
      setProfile(updated);
      setShowProfileEdit(false);

      if (!conversationId) {
        const conv = await api.createConversation();
        writeStoredConversationId(conv.conversation_id);
        setConversationId(conv.conversation_id);
        const snap = await api.getConversation(conv.conversation_id);
        setUiState((prev) => ({ ...prev, cart: snap.cart }));
      } else {
        const snap = await api.getConversation(conversationId);
        setUiState((prev) => ({
          ...prev,
          cart: snap.cart,
          pendingQuestion: snap.pending_question ?? null,
          displayedQuestionId: snap.pending_question ? prev.displayedQuestionId : null
        }));
      }
      setAuthPhase('ready');
      setLiveAnnouncement('Profile saved.');
    } catch (err) {
      setErrorAnnouncement(err instanceof Error ? err.message : 'Failed to save profile');
    } finally {
      setBusy(false);
    }
  };

  const runTurn = async (
    input:
      | { text: string }
      | { action: 'SELECT'; payload: { option_id: string } }
      | { action: 'EDIT'; payload: Edit }
      | { action: 'REVIEW'; payload: { cart_id: string; cart_rev: number } }
      | { action: 'ANSWER'; payload: { yes: boolean } }
      | { action: 'TRACK' | 'CANCEL'; payload: { order_id: string } },
    questionId?: string
  ): Promise<void> => {
    if (!conversationId || busy) return;
    setBusy(true);
    setErrorAnnouncement('');

    if ('text' in input) {
      setUiState((prev) => ({
        ...prev,
        messages: [
          ...prev.messages,
          { id: `diner-${prev.messages.length + 1}`, sender: 'diner', text: input.text }
        ]
      }));
    }

    try {
      const events = await api.submitTurnStream(
        conversationId,
        {
          client_turn_key: makeClientTurnKey(),
          input,
          ...(questionId ? { question_id: questionId } : {})
        },
        (evt) => {
          setUiState((prev) => applyTurnEvents(prev, [evt]));
          if (evt.type === 'question') {
            setApprovalDismissedForId(null);
          }
        }
      );
      const textMsg = events
        .filter((e) => e.type === 'text_delta')
        .map((e) => (e.type === 'text_delta' ? e.payload.text : ''))
        .join(' ')
        .trim();
      if (textMsg.length > 0) {
        setLiveAnnouncement(textMsg);
      }
      const errEvt = events.find((e) => e.type === 'error');
      if (errEvt && errEvt.type === 'error') {
        setErrorAnnouncement(errEvt.payload.error.message);
      }
      if (
        (('action' in input && input.action === 'ANSWER') || questionId !== undefined) &&
        !events.some((e) => e.type === 'order' || e.type === 'question')
      ) {
        const snap = await api.getConversation(conversationId);
        setUiState((prev) => ({
          ...prev,
          cart: snap.cart,
          pendingQuestion: snap.pending_question ?? null,
          displayedQuestionId: snap.pending_question ? prev.displayedQuestionId : null,
          checkoutState: snap.checkout?.state ?? null,
          trackedOrder:
            snap.checkout?.state === 'PLACED'
              ? applyOrderSseEvent(prev.trackedOrder, {
                  event: 'snapshot',
                  data: snap.checkout.order
                })
              : prev.trackedOrder
        }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Turn failed';
      setErrorAnnouncement(msg);
    } finally {
      setBusy(false);
    }
  };

  const refreshConversation = async (): Promise<void> => {
    if (!conversationId || busy) return;
    setBusy(true);
    setErrorAnnouncement('');
    try {
      const snap = await api.getConversation(conversationId);
      setUiState((prev) => ({
        ...prev,
        cart: snap.cart,
        pendingQuestion: snap.pending_question ?? null,
        displayedQuestionId: null,
        checkoutState: snap.checkout?.state ?? null,
        trackedOrder:
          snap.checkout?.state === 'PLACED'
            ? applyOrderSseEvent(prev.trackedOrder, {
                event: 'snapshot',
                data: snap.checkout.order
              })
            : prev.trackedOrder
      }));
      if (snap.pending_question) {
        setApprovalDismissedForId(null);
      }
      setLiveAnnouncement('Conversation state refreshed.');
    } catch (err) {
      setErrorAnnouncement(err instanceof Error ? err.message : 'Refresh failed');
    } finally {
      setBusy(false);
    }
  };

  const renderCartBody = (): React.ReactElement => {
    const cart = uiState.cart;
    return (
      <div>
        <h2>Your Cart</h2>
        {cart?.review_required && (
          <div className="warn-banner" role="status">
            Your profile changed. Please review or remove conflicting items before checkout.
          </div>
        )}
        {!cart || cart.lines.length === 0 ? (
          <>
            <p>Your cart is empty. Search for a dish in chat to get started.</p>
            {cart?.ref && (
              <>
                <p>Clear keeps your current filters. Start a new order to reset them.</p>
                <button type="button" className="btn" disabled={busy} onClick={() => {
                  if (!cart.ref || !window.confirm('End this task and remove its filters? Your saved diet, allergies and budget will still apply.')) return;
                  void runTurn({ action: 'EDIT', payload: { action: 'ABANDON', expected: cart.ref, end_task_confirmed: true } });
                }}>Start new order</button>
              </>
            )}
          </>
        ) : (
          <div>
            {cart.restaurant && <p><strong>{cart.restaurant.name}</strong> ({cart.restaurant.city})</p>}
            <ul style={{ paddingLeft: 18, margin: '8px 0' }}>
              {cart.lines.map((line) => (
                <li key={line.dish_id} style={{ marginBottom: 10 }}>
                  <div>
                    <strong>{line.name}</strong> — <span className="tabular">{formatInr(line.line_total)}</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !cart.ref}
                      aria-label={`Decrease ${line.name}`}
                      onClick={() => {
                        if (!cart.ref) return;
                        if (line.quantity <= 1) {
                          void runTurn({
                            action: 'EDIT',
                            payload: { action: 'REMOVE', expected: cart.ref, dish_id: line.dish_id }
                          });
                        } else {
                          void runTurn({
                            action: 'EDIT',
                            payload: {
                              action: 'SET',
                              expected: cart.ref,
                              dish_id: line.dish_id,
                              quantity: line.quantity - 1
                            }
                          });
                        }
                      }}
                    >
                      −
                    </button>
                    <span className="pill tabular" aria-label={`Quantity ${line.quantity}`}>
                      Qty {line.quantity}
                    </span>
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !cart.ref}
                      aria-label={`Increase ${line.name}`}
                      onClick={() => {
                        if (!cart.ref) return;
                        void runTurn({
                          action: 'EDIT',
                          payload: {
                            action: 'SET',
                            expected: cart.ref,
                            dish_id: line.dish_id,
                            quantity: line.quantity + 1
                          }
                        });
                      }}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={busy || !cart.ref}
                      onClick={() => {
                        if (!cart.ref) return;
                        void runTurn({
                          action: 'EDIT',
                          payload: { action: 'REMOVE', expected: cart.ref, dish_id: line.dish_id }
                        });
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="tabular" style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
              <div>Subtotal: {formatInr(cart.totals.subtotal)}</div>
              <div>Fees: {formatInr(cart.totals.fees)}</div>
              <div><strong>Total: {formatInr(cart.totals.total)}</strong></div>
              <div>ETA: {cart.eta_minutes !== null ? `${cart.eta_minutes} min` : 'Address needed'}</div>
              <div style={{ fontSize: '0.875rem', color: 'var(--ink-muted)' }}>Simulated delivery</div>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !cart.ref || uiState.checkoutState === 'UNKNOWN'}
                onClick={() => {
                  setMobileCartOpen(false);
                  if (
                    uiState.pendingQuestion &&
                    approvalDismissedForId === uiState.pendingQuestion.question_id &&
                    cart.ref &&
                    uiState.pendingQuestion.quote.cart.ref?.cart_id === cart.ref.cart_id &&
                    uiState.pendingQuestion.quote.cart.ref?.cart_rev === cart.ref.cart_rev &&
                    !cart.review_required
                  ) {
                    setApprovalDismissedForId(null);
                    return;
                  }
                  if (cart.ref) {
                    void runTurn({ action: 'REVIEW', payload: cart.ref });
                  }
                }}
              >
                Review order
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !cart.ref}
                onClick={() => {
                  if (!cart.ref) return;
                  void runTurn({ action: 'EDIT', payload: { action: 'CLEAR', expected: cart.ref } });
                }}
              >
                Clear
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const renderProfileFields = (): React.ReactElement => (
    <>
      <label className="field">
        <span>City</span>
        <select value={city} onChange={(e) => setCity(e.target.value as Profile['city'])}>
          {CITIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Diet</span>
        <select value={diet} onChange={(e) => setDiet(e.target.value as Profile['diet'])}>
          {DIETS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </label>
      <fieldset style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10 }}>
        <legend>Allergens to exclude</legend>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          {CANONICAL_ALLERGENS.map((alg) => (
            <label key={alg} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={allergens.includes(alg)}
                onChange={(e) => {
                  setAllergens((prev) =>
                    e.target.checked ? [...prev, alg] : prev.filter((x) => x !== alg)
                  );
                }}
              />
              <span>{alg}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="field">
        <span>Default budget (INR)</span>
        <input
          type="number"
          min={0}
          step="1"
          value={budgetInput}
          onChange={(e) => setBudgetInput(e.target.value)}
          required
        />
      </label>
      <label className="field">
        <span>Address label</span>
        <input
          type="text"
          placeholder="e.g. Office / Home"
          value={addressLabel}
          onChange={(e) => setAddressLabel(e.target.value)}
          required
        />
      </label>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <label className="field">
          <span>Latitude</span>
          <input
            type="number"
            step="any"
            value={latInput}
            onChange={(e) => setLatInput(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span>Longitude</span>
          <input
            type="number"
            step="any"
            value={lngInput}
            onChange={(e) => setLngInput(e.target.value)}
            required
          />
        </label>
      </div>
    </>
  );

  if (authPhase === 'login') {
    return (
      <main className="app-shell">
        <header className="top-bar">
          <span className="brand">Twiggy Genie</span>
          <span className="pill">Simulated delivery</span>
        </header>
        <section className="card" style={{ maxWidth: 480, margin: '24px auto', width: '100%' }}>
          <h1>Sign in to Twiggy Genie</h1>
          <p>
            {authMode === 'supabase'
              ? 'Sign in or create an account, or enter immediately with a 1-click demo diner session.'
              : 'Use your account token or start a 1-click demo diner session.'}
          </p>
          {errorAnnouncement && (
            <div className="error-banner" role="alert">
              {errorAnnouncement}
            </div>
          )}
          {authMode === 'supabase' && supabaseConfig ? (
            <>
              <form className="field-grid" onSubmit={(e) => void handleEmailLoginSubmit(e)}>
                <label className="field">
                  <span>Email</span>
                  <input
                    type="email"
                    autoComplete="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    required
                  />
                </label>
                <label className="field">
                  <span>Password</span>
                  <input
                    type="password"
                    autoComplete={emailAuthAction === 'signup' ? 'new-password' : 'current-password'}
                    minLength={6}
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    required
                  />
                </label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {emailAuthAction === 'signup' ? 'Create account' : 'Sign in with email'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy}
                    onClick={() =>
                      setEmailAuthAction((prev) => (prev === 'signin' ? 'signup' : 'signin'))
                    }
                  >
                    {emailAuthAction === 'signup' ? 'Have an account? Sign in' : 'Create account'}
                  </button>
                </div>
              </form>
              <hr style={{ margin: '16px 0', border: 0, borderTop: '1px solid var(--border)' }} />
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={() => void handleDemoLogin()}
              >
                Quick Demo Diner (1-click guest)
              </button>
              <details style={{ marginTop: 14 }}>
                <summary style={{ cursor: 'pointer', fontSize: '0.9rem', color: 'var(--ink-muted)' }}>
                  Developer / Provider token sign-in
                </summary>
                <form
                  className="field-grid"
                  style={{ marginTop: 10 }}
                  onSubmit={(e) => void handleLoginSubmit(e)}
                >
                  <label className="field">
                    <span>Provider token</span>
                    <input
                      type="text"
                      value={providerToken}
                      onChange={(e) => setProviderToken(e.target.value)}
                      required
                    />
                  </label>
                  <button type="submit" className="btn" disabled={busy}>
                    Sign in
                  </button>
                </form>
              </details>
            </>
          ) : (
            <>
              <form className="field-grid" onSubmit={(e) => void handleLoginSubmit(e)}>
                <label className="field">
                  <span>Provider token</span>
                  <input
                    type="text"
                    value={providerToken}
                    onChange={(e) => setProviderToken(e.target.value)}
                    required
                  />
                </label>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Sign in
                </button>
              </form>
              <hr style={{ margin: '16px 0', border: 0, borderTop: '1px solid var(--border)' }} />
              <button
                type="button"
                className="btn"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={() => void handleDemoLogin()}
              >
                Quick Demo Diner (1-click guest)
              </button>
            </>
          )}
        </section>
      </main>
    );
  }

  if (authPhase === 'onboarding') {
    return (
      <main className="app-shell">
        <header className="top-bar">
          <span className="brand">Twiggy Genie</span>
          <span className="pill">Profile setup</span>
        </header>
        <section className="card" style={{ maxWidth: 540, margin: '16px auto', width: '100%' }}>
          <h1>Complete your profile</h1>
          <div className="warn-banner" role="note">
            Allergy information reflects menu labels only and cannot verify kitchen cross-contact.
          </div>
          {errorAnnouncement && (
            <div className="error-banner" role="alert">
              {errorAnnouncement}
            </div>
          )}
          <form className="field-grid" onSubmit={(e) => void handleProfileSave(e)}>
            {renderProfileFields()}
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save profile
            </button>
          </form>
        </section>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <div className="sr-only" aria-live="polite">
        {liveAnnouncement}
      </div>
      {errorAnnouncement && (
        <div className="error-banner" role="alert" style={{ marginBottom: 10 }}>
          {errorAnnouncement}
        </div>
      )}

      <header className="top-bar">
        <span className="brand">Twiggy Genie</span>
        <div className="top-meta">
          {profile && (
            <>
              <span className="pill">{profile.city}</span>
              <span className="pill">{profile.diet}</span>
              {profile.allergens.length > 0 && (
                <span className="pill">No: {profile.allergens.join(', ')}</span>
              )}
            </>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (profile) syncFormFromProfile(profile);
              setShowProfileEdit(true);
            }}
          >
            Profile
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void api.logout().then(() => {
                writeStoredConversationId(null);
                setAuthPhase('login');
                setProfile(null);
                setConversationId(null);
                setUiState(createInitialWebState());
              });
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      <main className="main-grid">
        <section className="card chat-pane" aria-label="Genie chat">
          {uiState.checkoutState === 'UNKNOWN' && (
            <div className="warn-banner" role="status">
              <strong>Checking whether your order went through.</strong>
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void refreshConversation()}
                >
                  Check status
                </button>
              </div>
            </div>
          )}

          {uiState.checkoutState === 'NOT_PLACED' && (
            <div className="warn-banner" role="status">
              Your previous quote was not placed. Review your cart to create a fresh quote.
            </div>
          )}

          {uiState.messages.length === 0 ? (
            <div>
              <h2>What would you like to eat?</h2>
              <p>Try an example below to prefill your message, or type your own request.</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {EXAMPLE_PROMPTS.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="btn"
                    onClick={() => setDraftText(ex)}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="transcript">
              {uiState.messages.map((m) => (
                <article
                  key={m.id}
                  className={`msg ${m.sender === 'diner' ? 'msg-diner' : 'msg-genie'}`}
                >
                  <div className="msg-sender">{m.sender === 'diner' ? 'You' : 'Genie'}</div>
                  <div>{m.text}</div>
                </article>
              ))}
            </div>
          )}

          {uiState.toolTrace.length > 0 && (
            <details>
              <summary>Activity ({uiState.toolTrace.length})</summary>
              <ul>
                {uiState.toolTrace.map((t, idx) => (
                  <li key={`${t.name}-${idx}`}>
                    <strong>{t.name}</strong> ({t.status}): {t.summary}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {uiState.options.length > 0 && (
            <div className="options-list" aria-label="Dish options">
              {!busy && uiState.options.map((opt) => (
                <article key={opt.option_id} className="option-card">
                  <div className="option-header">
                    <span>
                      {opt.dish.name} · {opt.restaurant.name}
                    </span>
                    <span className="tabular">{formatInr(opt.dish.price)}</span>
                  </div>
                  <div style={{ fontSize: '0.875rem', color: 'var(--ink-muted)' }}>
                    {opt.dish.veg_type}
                    {opt.dish.jain_friendly ? ' · Jain' : ''}
                    {opt.dish.allergens.length > 0
                      ? ` · Allergens: ${opt.dish.allergens.join(', ')}`
                      : ' · No listed allergens'}
                    {` · Spice ${opt.dish.spice_level}/5 · Rating ${opt.dish.rating}`}
                    {opt.dish.eta_minutes !== null ? ` · ETA ${opt.dish.eta_minutes} min` : ''}
                  </div>
                  <div>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() =>
                        void runTurn({
                          action: 'SELECT',
                          payload: { option_id: opt.option_id }
                        })
                      }
                    >
                      Select {opt.dish.name}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}

          {uiState.trackedOrder && (
            <section className="card" aria-label="Order Tracking" style={{ background: '#f8fafc' }}>
              <h2>Order Tracking</h2>
              <p>
                Order ID: <code className="tabular">{uiState.trackedOrder.order.order_id}</code> ·{' '}
                <strong>{uiState.trackedOrder.order.status}</strong>
              </p>
              <p style={{ fontSize: '0.875rem', color: 'var(--ink-muted)' }}>
                Simulated delivery · Food ETA {uiState.trackedOrder.order.eta_minutes} min · Total{' '}
                <span className="tabular">{formatInr(uiState.trackedOrder.order.totals.total)}</span>
              </p>
              <ul>
                {uiState.trackedOrder.history.map((h) => (
                  <li key={`${h.seq}-${h.status}`}>
                    #{h.seq}: {h.status}
                  </li>
                ))}
              </ul>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() =>
                    void runTurn({
                      action: 'TRACK',
                      payload: { order_id: uiState.trackedOrder!.order.order_id }
                    })
                  }
                >
                  Refresh order
                </button>
                {(uiState.trackedOrder.order.status === 'PLACED' ||
                  uiState.trackedOrder.order.status === 'ACCEPTED') && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={busy}
                    onClick={() =>
                      void runTurn({
                        action: 'CANCEL',
                        payload: { order_id: uiState.trackedOrder!.order.order_id }
                      })
                    }
                  >
                    Cancel order
                  </button>
                )}
              </div>
            </section>
          )}

          <form
            className="composer-form"
            onSubmit={(e) => {
              e.preventDefault();
              const text = draftText.trim();
              if (!text || busy) return;
              setDraftText('');
              void runTurn({ text });
            }}
          >
            <label htmlFor="composer-input" className="sr-only">
              Message Genie
            </label>
            <div className="composer-row">
              <textarea
                id="composer-input"
                aria-label="Message Genie"
                className="composer-input"
                rows={2}
                placeholder="Ask Genie for dishes, edits, or order status…"
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const text = draftText.trim();
                    if (text && !busy) {
                      setDraftText('');
                      void runTurn({ text });
                    }
                  }
                }}
              />
              <button type="submit" className="btn btn-primary" disabled={busy || !draftText.trim()}>
                Send
              </button>
            </div>
          </form>
        </section>

        <aside className="card cart-sidebar" aria-label="Order Cart">
          {renderCartBody()}
        </aside>
      </main>

      <div className="mobile-cart-bar">
        <span className="tabular">
          Cart: {uiState.cart?.lines.reduce((acc, l) => acc + l.quantity, 0) ?? 0} item(s) ·{' '}
          {formatInr(uiState.cart?.totals.total ?? 0)}
        </span>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => setMobileCartOpen(true)}
        >
          Open cart ({uiState.cart?.lines.length ?? 0})
        </button>
      </div>

      {mobileCartOpen && (
        <div className="modal-backdrop">
          <div
            ref={modalRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-cart-heading"
          >
            <h2 id="mobile-cart-heading" ref={modalHeadingRef} tabIndex={-1}>
              Cart Summary
            </h2>
            {renderCartBody()}
            <button
              type="button"
              className="btn"
              onClick={() => {
                setMobileCartOpen(false);
                lastTriggerRef.current?.focus();
              }}
            >
              Close
            </button>
          </div>
        </div>
      )}

      {approvalDialogVisible && activeQuestion && (
        <div className="modal-backdrop">
          <div
            ref={modalRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-heading"
          >
            <h2 id="approval-heading" ref={modalHeadingRef} tabIndex={-1}>
              Review order · Step {activeQuestion.step}
            </h2>
            <div className="warn-banner">
              Simulated delivery · Destination: {activeQuestion.quote.address.label} · ETA{' '}
              {activeQuestion.quote.cart.eta_minutes ?? 0} min
            </div>
            <div>
              <strong>{activeQuestion.quote.cart.restaurant?.name}</strong>
              <ul>
                {activeQuestion.quote.cart.lines.map((l) => (
                  <li key={l.dish_id} className="tabular">
                    {l.quantity}x {l.name} @ {formatInr(l.unit_price)} = {formatInr(l.line_total)}
                  </li>
                ))}
              </ul>
              <div className="tabular">
                <div>Subtotal: {formatInr(activeQuestion.quote.cart.totals.subtotal)}</div>
                <div>Fees: {formatInr(activeQuestion.quote.cart.totals.fees)}</div>
                <div>
                  <strong>Payable Total: {formatInr(activeQuestion.quote.cart.totals.total)}</strong>
                </div>
              </div>
              <p style={{ fontSize: '0.875rem', color: 'var(--ink-muted)' }}>
                Active filters: {activeQuestion.quote.effective_diet_types.join(', ')}
                {activeQuestion.quote.require_jain ? ' (Jain)' : ''}
                {activeQuestion.quote.exclude_allergens.length > 0
                  ? ` · Excluding: ${activeQuestion.quote.exclude_allergens.join(', ')}`
                  : ''}
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={
                  !isApprovalActionEnabled(
                    activeQuestion,
                    uiState.displayedQuestionId,
                    busy
                  )
                }
                onClick={() =>
                  void runTurn(
                    { action: 'ANSWER', payload: { yes: true } },
                    activeQuestion.question_id
                  )
                }
              >
                {getApprovalButtonLabel(activeQuestion.step, activeQuestion.quote)}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={
                  !isApprovalActionEnabled(
                    activeQuestion,
                    uiState.displayedQuestionId,
                    busy
                  )
                }
                onClick={() =>
                  void runTurn(
                    { action: 'ANSWER', payload: { yes: false } },
                    activeQuestion.question_id
                  )
                }
              >
                Decline
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setApprovalDismissedForId(activeQuestion.question_id);
                  lastTriggerRef.current?.focus();
                }}
              >
                Edit cart
              </button>
            </div>
          </div>
        </div>
      )}

      {showProfileEdit && (
        <div className="modal-backdrop">
          <div
            ref={modalRef}
            className="modal-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-edit-heading"
          >
            <h2 id="profile-edit-heading" ref={modalHeadingRef} tabIndex={-1}>
              Update profile
            </h2>
            <div className="warn-banner" role="note" style={{ marginBottom: 10 }}>
              Allergy information reflects menu labels only and cannot verify kitchen cross-contact.
            </div>
            <form className="field-grid" onSubmit={(e) => void handleProfileSave(e)}>
              {renderProfileFields()}
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  Save profile
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setShowProfileEdit(false);
                    lastTriggerRef.current?.focus();
                  }}
                >
                  Close
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
