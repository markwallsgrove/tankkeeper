import { mdiHelpCircleOutline } from "@mdi/js";
import type { TemplateResult } from "lit";
import { iconButton } from "./buttons";

/** GitHub's issue chooser: ask a question, report a problem or suggest an idea, with links to the docs. */
export const HELP_URL = "https://github.com/markwallsgrove/tankkeeper/issues/new/choose";

/** The button that opens TankKeeper's help in a new tab, leaving Home Assistant where it was. */
export function helpButton(): TemplateResult {
  return iconButton({
    icon: mdiHelpCircleOutline,
    label: "Get help",
    className: "help",
    onClick: () => {
      window.open(HELP_URL, "_blank", "noopener");
    },
  });
}
