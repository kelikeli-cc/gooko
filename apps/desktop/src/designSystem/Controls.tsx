import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Avatar } from "@/components/ui/Avatar";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardRow } from "@/components/ui/Card";
import { Checkbox } from "@/components/ui/Checkbox";
import { DateField } from "@/components/ui/DateField";
import { AlertDialog, Dialog } from "@/components/ui/Dialog";
import { Dot } from "@/components/ui/Dot";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { IconButton } from "@/components/ui/IconButton";
import { Kbd } from "@/components/ui/Kbd";
import { DropdownMenu } from "@/components/ui/Menu";
import { NumberInput } from "@/components/ui/NumberInput";
import { Progress } from "@/components/ui/Progress";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Slider } from "@/components/ui/Slider";
import { Spinner } from "@/components/ui/Spinner";
import { Switch } from "@/components/ui/Switch";
import { TextArea } from "@/components/ui/TextArea";
import { TextButton } from "@/components/ui/TextButton";
import { TextField } from "@/components/ui/TextField";
import { toast } from "@/components/ui/Toaster";
import { ToggleGroup } from "@/components/ui/ToggleGroup";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconDotGrid1x3Horizontal, IconPencil, IconPlusMedium, IconTrashCan } from "@/icons/central";
import { colors, fontSize, lineHeight } from "@/theme/tokens.stylex";
import { Icon } from "../icon.tsx";
import type { Section } from "./Foundations.tsx";

const SIZES = ["sm", "md", "lg"] as const;
const PLACES = [
  { value: "here", label: "This computer" },
  { value: "there", label: "Mac mini" },
];

function Line({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div {...stylex.props(styles.line)}>
      <span {...stylex.props(styles.name)}>{name}</span>
      <div {...stylex.props(styles.row)}>{children}</div>
    </div>
  );
}

function Heights() {
  const [place, setPlace] = useState("here");
  const [text, setText] = useState("Ada");
  const [count, setCount] = useState<number | null>(3);
  return (
    <div {...stylex.props(styles.stack)}>
      {SIZES.map((size) => (
        <Line key={size} name={size}>
          <Button size={size}>Save</Button>
          <Button size={size} variant="secondary">
            Cancel
          </Button>
          <TextField size={size} value={text} onChange={(event) => setText(event.target.value)} aria-label="Name" xstyle={styles.field} />
          <Select size={size} options={PLACES} value={place} onChange={setPlace} aria-label="Computer" xstyle={styles.field} />
          <NumberInput size={size} value={count} onValueChange={setCount} aria-label="Days" />
          {size !== "lg" && <SegmentedControl size={size} aria-label="Place" options={PLACES} value={place} onChange={setPlace} />}
          {size !== "lg" && <IconButton size={size} icon={IconDotGrid1x3Horizontal} label="More" />}
        </Line>
      ))}
    </div>
  );
}

function Buttons() {
  const [open, setOpen] = useState(false);
  return (
    <div {...stylex.props(styles.stack)}>
      {(["primary", "secondary", "ghost", "destructive"] as const).map((variant) => (
        <Line key={variant} name={variant}>
          <Button variant={variant}>Save changes</Button>
          <Button variant={variant} icon={<Icon icon={IconPlusMedium} />}>
            Add
          </Button>
          <Button variant={variant} loading>
            Saving
          </Button>
          <Button variant={variant} disabled>
            Not now
          </Button>
        </Line>
      ))}
      <Line name="icon only">
        <IconButton icon={IconPencil} label="Edit" />
        <IconButton icon={IconPencil} label="Edit" pressed />
        <IconButton icon={IconPencil} label="Edit" disabled />
        <IconButton size="sm" icon={IconPencil} label="Edit" />
      </Line>
      <Line name="words only">
        <TextButton>Show all</TextButton>
        <TextButton size="md" open={open} onClick={() => setOpen(!open)}>
          Other ways
        </TextButton>
        <TextButton disabled>Not yet</TextButton>
      </Line>
    </div>
  );
}

const MODELS = Array.from({ length: 60 }, (_, i) => ({
  value: `model-${i}`,
  label: `Model ${i}`,
  group: i < 4 ? "Recommended" : "Others",
  description: i % 2 ? "Acme" : "Example",
}));

function Fields() {
  const [name, setName] = useState("Ada");
  const [day, setDay] = useState("2026-12-27");
  const [note, setNote] = useState("");
  const [place, setPlace] = useState("here");
  const [model, setModel] = useState("model-3");
  return (
    <div {...stylex.props(styles.columns)}>
      <TextField label="Name" hint="Shown to everyone here" value={name} onChange={(event) => setName(event.target.value)} clearable />
      <TextField label="Address" error="This address is taken" defaultValue="acme/app" />
      <TextField label="Token" optional placeholder="Paste it here" />
      <Field label="Computer" hint="Where its tasks run">
        {(control) => <Select {...control} options={PLACES} value={place} onChange={setPlace} />}
      </Field>
      <Field label="Model" hint="More than one can read through">
        {(control) => (
          <SearchSelect {...control} options={MODELS} value={model} onChange={setModel} searchPlaceholder="Search models" emptyText="Nothing found" />
        )}
      </Field>
      <DateField value={day} onChange={setDay} aria-label="Day" />
      <TextArea label="Note" value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should it do?" />
      <TextField label="Not yours to change" value="Owner" disabled readOnly />
    </div>
  );
}

function Choices() {
  const [on, setOn] = useState(true);
  const [level, setLevel] = useState(40);
  const [days, setDays] = useState<string[]>(["mon"]);
  const [tab, setTab] = useState("one");
  const tabs = [
    { value: "one", label: "Overview" },
    { value: "two", label: "Files", count: 3 },
  ];
  return (
    <div {...stylex.props(styles.stack)}>
      <Line name="Switch">
        <Switch checked={on} onCheckedChange={setOn} aria-label="On" />
        <Switch size="sm" checked={on} onCheckedChange={setOn} aria-label="On, small" />
        <Switch checked={false} disabled aria-label="Off" />
      </Line>
      <Line name="Checkbox">
        <Checkbox checked={on} onCheckedChange={setOn} label="Tell me when it is done" />
        <Checkbox indeterminate label="Some of them" />
        <Checkbox disabled label="Not here" />
      </Line>
      <Line name="Slider">
        <Slider value={level} onValueChange={setLevel} aria-label="Level" xstyle={styles.field} />
      </Line>
      <Line name="ToggleGroup">
        <ToggleGroup
          aria-label="Days"
          value={days}
          onChange={setDays}
          items={[
            { value: "mon", label: "Mon" },
            { value: "tue", label: "Tue" },
            { value: "wed", label: "Wed" },
          ]}
        />
      </Line>
      {(["tray", "underline", "pill"] as const).map((variant) => (
        <Line key={variant} name={variant}>
          <SegmentedControl variant={variant} aria-label={variant} options={tabs} value={tab} onChange={setTab} />
        </Line>
      ))}
    </div>
  );
}

function Marks() {
  return (
    <div {...stylex.props(styles.stack)}>
      <Line name="Badge">
        {(["neutral", "info", "success", "warning", "danger", "purple"] as const).map((tone) => (
          <Badge key={tone} tone={tone}>
            {tone}
          </Badge>
        ))}
        <Badge count={12} />
      </Line>
      <Line name="StatusText">
        <StatusText tone="ok">Connected</StatusText>
        <StatusText tone="warn">Sign in again</StatusText>
        <StatusText>Offline</StatusText>
      </Line>
      <Line name="Dot">
        <Dot tone="new" />
        <Dot tone="wait" />
        <Dot tone="ok" />
        <Dot tone="idle" />
      </Line>
      <Line name="Kbd">
        <Kbd keys="⌘K" />
        <Kbd size="md" keys="⇧⌘P" />
      </Line>
      <Line name="Avatar">
        <Avatar name="Ada Lovelace" size={24} />
        <Avatar name="Grace Hopper" size={32} />
        <Avatar name="Oki" size={48} shape="square" />
      </Line>
      <Line name="Waiting">
        <Spinner />
        <span {...stylex.props(styles.field)}>
          <Progress value={64} label="Copied" />
        </span>
        <Skeleton width={160} />
      </Line>
    </div>
  );
}

function Cards() {
  return (
    <div {...stylex.props(styles.columns)}>
      <Card>
        <CardHeader title="Weekly report" description="Every Friday at 17:00" action={<Switch size="sm" defaultChecked aria-label="On" />} />
        <CardContent>Reads the week’s tasks and writes one page about them.</CardContent>
      </Card>
      <Card selected>
        <CardHeader title="Selected" description="What the page beside it is about" />
      </Card>
      <Card flush>
        <CardRow onClick={() => {}}>Release rules</CardRow>
        <CardRow onClick={() => {}}>People</CardRow>
        <CardRow>Only read</CardRow>
      </Card>
      <Card flush>
        <CardRow roomy>
          <span {...stylex.props(styles.grow)}>Quiet hours</span>
          <Switch defaultChecked aria-label="Quiet hours" />
        </CardRow>
        <CardRow roomy>
          <span {...stylex.props(styles.grow)}>Sounds</span>
          <Switch aria-label="Sounds" />
        </CardRow>
      </Card>
      <Card quiet>Calm and short. Says what is stuck first.</Card>
      <EmptyState title="Nothing here yet" text="What it finds will be listed here." action={<Button variant="secondary">Look again</Button>} />
    </div>
  );
}

function Floating() {
  const [dialog, setDialog] = useState(false);
  const [alert, setAlert] = useState(false);
  return (
    <div {...stylex.props(styles.row)}>
      <DropdownMenu
        trigger={({ triggerProps }) => (
          <Button variant="secondary" {...triggerProps}>
            Menu
          </Button>
        )}
        items={[
          { label: "Edit", icon: IconPencil, shortcut: "⌘E" },
          { label: "Add below", icon: IconPlusMedium },
          { label: "Delete", icon: IconTrashCan, danger: true, divider: true },
        ]}
      />
      <Tooltip content="Opens beside the chat" shortcut="⌘\">
        <Button variant="secondary">Tooltip: rest on it</Button>
      </Tooltip>
      <Button variant="secondary" onClick={() => setDialog(true)}>
        Dialog
      </Button>
      <Button variant="secondary" onClick={() => setAlert(true)}>
        Question
      </Button>
      <Button variant="secondary" onClick={() => toast("Task archived", { action: { label: "Undo", onClick: () => {} } })}>
        Toast
      </Button>
      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Rename the task"
        description="The branch keeps its name."
        footer={<Button onClick={() => setDialog(false)}>Save</Button>}
      >
        <TextField label="Name" defaultValue="Tidy the panel" />
      </Dialog>
      <AlertDialog open={alert} onOpenChange={setAlert} title="Delete this routine?" description="What it wrote stays." confirmLabel="Delete" danger />
    </div>
  );
}

export const CONTROL_SECTIONS: readonly Section[] = [
  { title: "Heights", note: "Controls of one size stand in one line: 24, 28 and 32.", Body: Heights },
  { title: "Buttons", note: "One primary button in a place. Destructive only for what cannot be undone.", Body: Buttons },
  { title: "Fields", note: "The name above, one line below: a hint, or what is wrong.", Body: Fields },
  { title: "Choices", note: "A switch acts at once, a checkbox with the form around it.", Body: Choices },
  { title: "Marks", note: "At most one badge in a row; a normal state is plain text.", Body: Marks },
  { title: "Cards", note: "White with an edge for what can be pressed, gray without one for what is only read.", Body: Cards },
  { title: "Floating", note: "Menus, dialogs and messages. They come quickly and leave at once.", Body: Floating },
];

const styles = stylex.create({
  stack: { display: "grid", gap: 16 },
  grow: { flex: 1, minWidth: 0 },
  line: { display: "flex", alignItems: "center", gap: 16, minWidth: 0 },
  name: { flexShrink: 0, width: 88, fontSize: fontSize.small, lineHeight: lineHeight.small, color: colors.muted },
  row: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, minWidth: 0 },
  field: { width: 160 },
  columns: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", alignItems: "start", gap: 20 },
});
