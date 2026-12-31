import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ds";

/** A calm message, always with an icon and a heading. */
export function Note(props: {
  icon: IconName;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="ob-note">
      <Icon name={props.icon} size={20} />
      <div>
        <strong>{props.title}</strong>
        {props.children}
      </div>
    </div>
  );
}
