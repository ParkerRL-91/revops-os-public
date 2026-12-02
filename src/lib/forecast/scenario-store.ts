import { create } from "zustand";

interface Scenario {
  id: string;
  name: string;
  description: string | null;
  status: string;
  isBaseline: boolean;
  lastComputedAt: string | null;
}

interface ScenarioState {
  scenarios: Scenario[];
  activeScenarioId: string | null;
  loading: boolean;

  // Guided setup wizard. `setupWizardCreateNew` tells the wizard to
  // start on the create step rather than resuming the active scenario's setup.
  setupWizardOpen: boolean;
  setupWizardCreateNew: boolean;

  setScenarios: (scenarios: Scenario[]) => void;
  setActiveScenario: (id: string) => void;
  setLoading: (loading: boolean) => void;

  openSetupWizard: (createNew?: boolean) => void;
  closeSetupWizard: () => void;

  fetchScenarios: () => Promise<void>;
  createScenario: (name: string, description?: string) => Promise<Scenario | null>;
}

export const useScenarioStore = create<ScenarioState>((set, get) => ({
  scenarios: [],
  activeScenarioId: null,
  loading: true,
  setupWizardOpen: false,
  setupWizardCreateNew: false,

  setScenarios: (scenarios) => set({ scenarios }),
  setActiveScenario: (id) => set({ activeScenarioId: id }),
  setLoading: (loading) => set({ loading }),

  openSetupWizard: (createNew = false) =>
    set({ setupWizardOpen: true, setupWizardCreateNew: createNew }),
  closeSetupWizard: () => set({ setupWizardOpen: false, setupWizardCreateNew: false }),

  fetchScenarios: async () => {
    set({ loading: true });
    try {
      const res = await fetch("/api/forecast/scenarios");
      const data = await res.json();
      const scenarios = data.scenarios || [];
      set({ scenarios, loading: false });

      // Auto-select baseline or first scenario, never an archived one
      const current = get().activeScenarioId;
      const currentScenario = scenarios.find((s: Scenario) => s.id === current);
      if (!current || !currentScenario || currentScenario.status === "archived") {
        const active = scenarios.filter((s: Scenario) => s.status !== "archived");
        const baseline = active.find((s: Scenario) => s.isBaseline);
        set({ activeScenarioId: baseline?.id || active[0]?.id || null });
      }
    } catch {
      set({ loading: false });
    }
  },

  createScenario: async (name, description) => {
    try {
      const res = await fetch("/api/forecast/scenarios", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description }),
      });
      const data = await res.json();
      if (data.scenario) {
        await get().fetchScenarios();
        set({ activeScenarioId: data.scenario.id });
        return data.scenario;
      }
      return null;
    } catch {
      return null;
    }
  },
}));
