// The loading shapes of the lazily loaded settings pages. The same component stands in while the page's code loads
// (with its header) and while the page waits for its data (under its real header), so nothing jumps between the two.
import * as stylex from "@stylexjs/stylex";
import { Loading, Skeleton } from "@/components/ui/Skeleton";
import { routineStyles } from "../routines/routines.styles.ts";
import { CardSkeleton } from "./SettingsSkeletons.tsx";
import { SkillGrid, SkillTileSkeleton } from "./SkillGrid.tsx";
import { settingsStyles } from "./settings.styles.ts";

const styles = stylex.create({
  headText: {
    display: "grid",
    gap: 4,
  },
  crumb: {
    marginBottom: 8,
  },
});

/** A page title, its line under it and, when the page has one, the add button on the right. */
function HeadSkeleton({ button = true, desc = true }: { readonly button?: boolean; readonly desc?: boolean }) {
  return (
    <header {...stylex.props(settingsStyles.headRow)}>
      <span {...stylex.props(styles.headText)}>
        <Skeleton width={136} height={24} radius={6} line={32} />
        {desc && <Skeleton width={260} height={12} line={20} />}
      </span>
      {button && <Skeleton width={96} height={24} radius={6} />}
    </header>
  );
}

export function RoutinesSkeleton({ label, withHead = false }: { readonly label: string; readonly withHead?: boolean }) {
  return (
    <Loading label={label}>
      {withHead && <HeadSkeleton />}
      <div {...stylex.props(routineStyles.proStack)}>
        <CardSkeleton bare rows={4} variant="toggle" label={label} />
      </div>
    </Loading>
  );
}

export function SkillsSkeleton({ label, withHead = false, gridLabel }: { readonly label: string; readonly withHead?: boolean; readonly gridLabel: string }) {
  return (
    <Loading label={label}>
      {withHead && <HeadSkeleton />}
      <div {...stylex.props(settingsStyles.barHeader, settingsStyles.capBar)}>
        <Skeleton width={320} height={24} radius={8} />
        <Skeleton width={200} height={24} radius={6} />
      </div>
      <SkillGrid label={gridLabel}>
        {[116, 132, 108, 124, 96, 128].map((w, i) => (
          <SkillTileSkeleton key={i} width={w} />
        ))}
      </SkillGrid>
    </Loading>
  );
}

/** The person's own assistant (its row and its model), then one more assistant under its heading. */
export function AssistantsSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label}>
      <HeadSkeleton button={false} />
      <header {...stylex.props(settingsStyles.head, settingsStyles.headFirst)}>
        <Skeleton width={88} height={13} line={20} />
      </header>
      <CardSkeleton rows={2} variant="list" label={label} bare />
      <header {...stylex.props(settingsStyles.head, settingsStyles.headRow)}>
        <Skeleton width={104} height={13} line={20} />
        <Skeleton width={72} height={24} radius={6} />
      </header>
      <CardSkeleton rows={2} variant="list" label={label} bare />
    </Loading>
  );
}

/** One project's page: the way back, its name and folder, then its name field and its source folders. */
export function ProjectDetailSkeleton({ label }: { readonly label: string }) {
  return (
    <Loading label={label}>
      <div {...stylex.props(styles.crumb)}>
        <Skeleton width={140} height={12} line={20} />
      </div>
      <HeadSkeleton button={false} />
      <header {...stylex.props(settingsStyles.head, settingsStyles.headFirst)}>
        <Skeleton width={72} height={13} line={20} />
      </header>
      <CardSkeleton rows={1} label={label} bare />
      <header {...stylex.props(settingsStyles.head)}>
        <Skeleton width={104} height={13} line={20} />
      </header>
      <CardSkeleton rows={1} variant="list" label={label} bare />
    </Loading>
  );
}
