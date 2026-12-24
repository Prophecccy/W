import * as LucideIcons from "lucide-react";

interface LucideIconProps extends LucideIcons.LucideProps {
  name: string;
  title?: string;
}

export function LucideIcon({ name, title, ...props }: LucideIconProps) {
  const cleanName = name ? name.replace(/^Lucide/, "") : "";
  const IconComponent = (
    (name ? (LucideIcons as any)[name] : undefined) ||
    (cleanName ? (LucideIcons as any)[cleanName] : undefined) ||
    (name ? (LucideIcons as any)[`Lucide${name}`] : undefined)
  ) as LucideIcons.LucideIcon | undefined;

  const hasAccessibleLabel = Boolean(
    title || props["aria-label"] || props["aria-labelledby"]
  );
  const a11yProps = {
    "aria-hidden": props["aria-hidden"] ?? (!hasAccessibleLabel || undefined),
    ...(title ? { role: "img", "aria-label": props["aria-label"] ?? title } : {}),
  };

  if (!IconComponent) {
    return <LucideIcons.HelpCircle {...props} {...a11yProps} />;
  }

  return <IconComponent {...props} {...a11yProps} />;
}
