import SettingRow from "./SettingRow";

interface InfoSettingsProps {
  appVersion: string | null;
}

export default function InfoSettings({ appVersion }: InfoSettingsProps) {
  return (
    <div className="divide-y divide-zinc-800">
      <SettingRow title="Version" description="The build of Kertas you're running right now">
        <span className="font-mono text-xs text-gray-400">{appVersion ? `v${appVersion}` : "unknown"}</span>
      </SettingRow>
    </div>
  );
}
