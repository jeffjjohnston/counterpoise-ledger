import { type ReactNode, useId } from "react";

type TabsProps = {
  tabs: {
    id: string;
    label: string;
    content: ReactNode;
  }[];
  activeTab: string;
  onTabChange: (tabId: string) => void;
};

export function Tabs({ tabs, activeTab, onTabChange }: TabsProps) {
  const prefix = useId();
  const activeTabContent = tabs.find((tab) => tab.id === activeTab)?.content;

  return (
    <div className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
      <div className="border-b border-border">
        <div className="flex" role="tablist" aria-label="Security details">
          {tabs.map((tab, index) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`${prefix}-${tab.id}`}
              aria-selected={activeTab === tab.id}
              aria-controls={`${prefix}-panel`}
              tabIndex={activeTab === tab.id ? 0 : -1}
              onKeyDown={(event) => {
                let next;
                switch (event.key) {
                  case "Home": next = 0; break;
                  case "End": next = tabs.length - 1; break;
                  case "ArrowRight": next = (index + 1) % tabs.length; break;
                  case "ArrowLeft": next = (index + tabs.length - 1) % tabs.length; break;
                  default: return;
                }
                event.preventDefault();
                document.getElementById(`${prefix}-${tabs[next].id}`)?.focus();
                onTabChange(tabs[next].id);
              }}
              onClick={() => onTabChange(tab.id)}
              className={`px-6 py-3 text-sm font-medium transition-colors border-b-2 ${
                activeTab === tab.id
                  ? "border-accent text-fg-accent font-bold underline underline-offset-4"
                  : "border-transparent text-fg-secondary hover:text-fg hover:border-surface-tertiary"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" id={`${prefix}-panel`} aria-labelledby={`${prefix}-${activeTab}`} tabIndex={0}>
        {activeTabContent}
      </div>
    </div>
  );
}
