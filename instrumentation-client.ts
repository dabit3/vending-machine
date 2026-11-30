import { installDomMutationGuard } from "./lib/dom-mutation-guard";

// Runs synchronously before React hydration so browser translators and
// extensions rewriting text nodes cannot crash DOM reconciliation.
installDomMutationGuard();
