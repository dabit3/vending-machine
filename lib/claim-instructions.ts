const CANCEL_NOTE =
  "If you already have a Devin subscription, please cancel your subscription first before using the coupon in order to not be charged. Go to Settings -> Plans -> Manage billing -> Cancel subscription.";

// Markdown: a numbered list whose first item carries nested bullets.
function subscriptionNote(firstOption: string, firstStep: string) {
  return [
    "If you already have a Devin subscription, you can redeem your coupon in one of two ways:",
    `1. ${firstOption}`,
    `   - ${firstStep}`,
    "   - Click Switch account",
    '   - Click "Create new account"',
    "2. Sign up with a completely new email address",
  ].join("\n");
}

function threeOptionNote(
  cancelOption: string,
  firstStep: string,
  leadIn = "If you already have a Devin subscription, you can redeem your coupon in one of these three ways:"
) {
  return [
    leadIn,
    `1. ${cancelOption}`,
    "2. Create a new account in your current org",
    `   - ${firstStep}`,
    "   - Click Switch account",
    '   - Click "Create new account"',
    "3. Sign up with a completely new email address",
  ].join("\n");
}

const ON_DEMAND_CREDITS_NOTE =
  "Using the code for on-demand credits? Redeem it at checkout on your current account. You don't need any of the steps below.";

function existingSubscriptionNote(label: string) {
  return threeOptionNote(
    "Cancel your current subscription, once the expiration date arrives sign up again with this code.",
    "Click on the account name in the admin settings",
    `If you already have a Devin subscription and want to use this code for a free Devin ${label} plan, redeem it in one of these three ways:`
  );
}

const PREVIOUS_EXISTING_SUBSCRIPTION_NOTE = threeOptionNote(
  "Cancel your current subscription, once the expiration date arrives sign up again with this code.",
  "Click on the account name in the admin settings"
);

const TOP_LEFT_SUBSCRIPTION_NOTE = threeOptionNote(
  "Cancel your current subscription, once the expiration date arrives sign up again with this code.",
  "Click on the account name in top left corner"
);

const CANCEL_ACCOUNT_SUBSCRIPTION_NOTE = threeOptionNote(
  "Cancel your account, once the expiration date arrives sign up again with this code",
  "Click on the account name in top left corner"
);

const TWO_OPTION_SUBSCRIPTION_NOTE = subscriptionNote(
  "Create a new account in your current org",
  "Click on the account name in top left corner"
);

const PREVIOUS_SUBSCRIPTION_NOTE = subscriptionNote(
  "Create new account in your current org",
  "Click on account name in top left corner"
);

const WINDSURF_NOTE =
  'If you had a previous Windsurf account and your code does not work (you may see "Exafunction" in the top left corner of the billing page), try using a new email address.';

const LEGACY_WINDSURF_NOTE =
  "If you had a previous Windsurf account and your code does not work, try using a new email address.";

function preset(label: string) {
  return {
    label,
    text: `Redeem at checkout for a free Devin ${label} plan or on-demand credits at https://app.devin.ai/.\n\n${ON_DEMAND_CREDITS_NOTE}\n\n${existingSubscriptionNote(label)}\n\n${WINDSURF_NOTE}`,
    // Earlier wordings still stored on events; rendered as `text`.
    legacyTexts: [
      `Redeem at checkout for a free Devin ${label} plan or on-demand credits at https://app.devin.ai/.\n\n${PREVIOUS_EXISTING_SUBSCRIPTION_NOTE}\n\n${WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${PREVIOUS_EXISTING_SUBSCRIPTION_NOTE}\n\n${WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${TOP_LEFT_SUBSCRIPTION_NOTE}\n\n${WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${TOP_LEFT_SUBSCRIPTION_NOTE}\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${CANCEL_ACCOUNT_SUBSCRIPTION_NOTE}\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${TWO_OPTION_SUBSCRIPTION_NOTE}\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${PREVIOUS_SUBSCRIPTION_NOTE}\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${CANCEL_NOTE}\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan at https://app.devin.ai/.\n\n${LEGACY_WINDSURF_NOTE}`,
      `Redeem at checkout for a free Devin ${label} plan. ${LEGACY_WINDSURF_NOTE}`,
    ],
  } as const;
}

export const CLAIM_INSTRUCTION_PRESETS = {
  pro: preset("Pro"),
  max: preset("Max"),
} as const;

export type ClaimInstructionPreset = keyof typeof CLAIM_INSTRUCTION_PRESETS;

export type ClaimInstructionsMode = "none" | ClaimInstructionPreset | "custom";

export function claimInstructionsMode(
  instructions: string
): ClaimInstructionsMode {
  if (!instructions.trim()) return "none";
  for (const [key, preset] of Object.entries(CLAIM_INSTRUCTION_PRESETS)) {
    if (
      preset.text === instructions ||
      preset.legacyTexts.some((legacy) => legacy === instructions)
    )
      return key as ClaimInstructionPreset;
  }
  return "custom";
}

// Instructions as attendees see them: exact legacy Pro/Max presets show the
// current wording.
export function resolveClaimInstructions(value: string): string {
  const mode = claimInstructionsMode(value);
  return mode === "pro" || mode === "max"
    ? CLAIM_INSTRUCTION_PRESETS[mode].text
    : value;
}

// Pasteable plain text: Markdown links become "label (url)" and emphasis
// markers are dropped; list numbering and indentation are kept.
export function claimInstructionsCopyText(value: string): string {
  return resolveClaimInstructions(value)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label: string, url: string) =>
      label === url ? url : `${label} (${url})`
    )
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .trim();
}
