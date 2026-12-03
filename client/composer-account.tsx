import { useComposer, useTranslation, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import { formatPercent, peakUsage } from "../shared/format";
import { ACCOUNT_METADATA_KEY, FAMILY_LABEL, FamilySchema, type Family } from "../shared/model";
import { policyOf } from "../shared/policy";
import { useStore, type AccountsStore } from "./store";
import { messages } from "./translations";

const AUTO_VALUE = "__auto__";

/**
 * Composer account selector for brand-new ("draft" and "new-workspace") chats so users can choose
 * which account starts the conversation BEFORE sending the first prompt.
 * Running "agent" composers use `ComposerPill` (`client/pills.ts`) instead to avoid duplicate UI.
 */
export function DraftAccountPicker({ store }: PluginComposerItemProps & { store: AccountsStore }) {
  const composer = useComposer();
  const { t } = useTranslation(messages);
  const { state } = useStore(store);

  if (composer.context === "agent") return null;
  if (!state || !state.showComposerPill || state.operatingMode === "opencodex") return null;

  const provider = composer.agent.provider;
  if (!provider) return null;

  const family: Family | undefined =
    state.providers[provider] ??
    (provider === "antigravity" ? "agy" : FamilySchema.safeParse(provider).data);
  if (!family || !policyOf(family).supportsMultiAccount) return null;

  const accounts = state.accounts.filter(
    (account) => account.family === family && account.status !== "signed_out" && account.status !== "disabled",
  );
  if (accounts.length < 2) return null;

  const rawSelected = composer.agent.metadata[ACCOUNT_METADATA_KEY];
  const selectedId = typeof rawSelected === "string" && accounts.some((a) => a.id === rawSelected) ? rawSelected : AUTO_VALUE;
  const defaultAcc = accounts.find((a) => a.isDefault) ?? accounts[0];

  const options = [
    {
      value: AUTO_VALUE,
      label: defaultAcc ? `${t("composerAuto")} (${defaultAcc.label})` : t("composerAuto"),
      description: t("composerAutoDesc"),
    },
    ...accounts.map((account) => {
      const peak = account.usage ? peakUsage(account.usage.windows) : null;
      const description =
        account.status === "limited"
          ? t("composerLimitReached")
          : peak
            ? `${formatPercent(peak.usedPercent)} ${t("composerUsedSuffix")}`
            : FAMILY_LABEL[family];
      return {
        value: account.id,
        label: account.label,
        description,
      };
    }),
  ];

  return (
    <Select
      title={`${FAMILY_LABEL[family]} ${t("accountLabelPrefix")}`}
      icon="CircleUserRound"
      value={selectedId}
      options={options}
      onValueChange={async ({ value }) => {
        await composer.setMetadata({ [ACCOUNT_METADATA_KEY]: value === AUTO_VALUE ? null : value });
      }}
    />
  );
}
