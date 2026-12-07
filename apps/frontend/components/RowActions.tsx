"use client";

import { CheckCircleOutlined, DeleteOutlined, EditOutlined, LoginOutlined, StopOutlined, UndoOutlined } from "@ant-design/icons";
import { Button, Popconfirm, Tooltip } from "antd";

/** Icon-only row actions for tables. Destructive ones always go through a Popconfirm. */
export function EditAction({
  onClick,
  title = "Edit",
  disabled,
  disabledReason,
}: {
  onClick: () => void;
  title?: string;
  disabled?: boolean;
  disabledReason?: string;
}) {
  return (
    <Tooltip title={disabled && disabledReason ? disabledReason : title}>
      <Button
        type="text"
        size="small"
        icon={<EditOutlined />}
        onClick={onClick}
        aria-label={title}
        disabled={disabled}
      />
    </Tooltip>
  );
}

export function DeleteAction({ onConfirm, confirmTitle, title = "Delete" }: { onConfirm: () => void; confirmTitle: string; title?: string }) {
  return (
    <Popconfirm title={confirmTitle} okText="Delete" okButtonProps={{ danger: true }} onConfirm={onConfirm}>
      <Tooltip title={title}>
        <Button type="text" size="small" danger icon={<DeleteOutlined />} aria-label={title} />
      </Tooltip>
    </Popconfirm>
  );
}

/** Undo-arrow icon that puts something back to its original settings, after a confirm. */
export function ResetAction({ onConfirm, confirmTitle, title = "Reset" }: { onConfirm: () => void; confirmTitle: string; title?: string }) {
  return (
    <Popconfirm title={confirmTitle} okText="Reset" okButtonProps={{ danger: true }} onConfirm={onConfirm}>
      <Tooltip title={title}>
        <Button type="text" size="small" icon={<UndoOutlined />} aria-label={title} />
      </Tooltip>
    </Popconfirm>
  );
}

/** Disable (red stop icon) when active, Enable (green check) otherwise; both confirm first. */
export function ToggleStatusAction({
  active,
  name,
  onConfirm,
  title = active ? "Disable" : "Enable",
  description,
}: {
  active: boolean;
  name: string;
  onConfirm: () => void;
  title?: string;
  description?: string;
}) {
  return (
    <Popconfirm
      title={`${title} ${name}?`}
      description={description}
      okText={title}
      okButtonProps={{ danger: active }}
      onConfirm={onConfirm}
    >
      <Tooltip title={title}>
        <Button
          type="text"
          size="small"
          danger={active}
          icon={active ? <StopOutlined /> : <CheckCircleOutlined className="text-emerald-600" />}
          aria-label={title}
        />
      </Tooltip>
    </Popconfirm>
  );
}

/** "Log in as" this user (company Admin only), after a confirm. */
export function LogInAsAction({ name, onConfirm }: { name: string; onConfirm: () => void }) {
  return (
    <Popconfirm
      title={`Log in as ${name}?`}
      description="You'll see and do everything as this user. Use “Back to my account” in the sidebar to return."
      okText="Log in as"
      onConfirm={onConfirm}
    >
      <Tooltip title="Log in as">
        <Button type="text" size="small" icon={<LoginOutlined />} aria-label="Log in as" />
      </Tooltip>
    </Popconfirm>
  );
}
