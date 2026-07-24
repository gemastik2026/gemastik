"use client";

import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

type ConfigRow = {
  id: string;
  name: string;
  operation: string;
  state: string;
  scheduleCron: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
};

export function ConfigurationList({ items, onRunNow, onPause, onDisable }: {
  items: ConfigRow[];
  onRunNow: (id: string) => void;
  onPause: (id: string) => void;
  onDisable: (id: string) => void;
}) {
  return <Table>
    <TableHeader>
      <TableRow>
        <TableHead>Name</TableHead>
        <TableHead>Operation</TableHead>
        <TableHead>State</TableHead>
        <TableHead>Schedule</TableHead>
        <TableHead>Last Run</TableHead>
        <TableHead>Actions</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      {items.map((item) => <TableRow key={item.id}>
        <TableCell className="font-medium">{item.name}</TableCell>
        <TableCell>{item.operation}</TableCell>
        <TableCell>{item.state}</TableCell>
        <TableCell>{item.scheduleCron ?? "—"}</TableCell>
        <TableCell>{item.lastRunAt ? new Date(item.lastRunAt).toLocaleDateString() : "—"}</TableCell>
        <TableCell>
          <div className="flex gap-1">
            <Button size="sm" variant="outline" onClick={() => onRunNow(item.id)}>Run</Button>
            <Button size="sm" variant="outline" onClick={() => onPause(item.id)}>{item.state === "paused" ? "Resume" : "Pause"}</Button>
            <Button size="sm" variant="outline" onClick={() => onDisable(item.id)}>Disable</Button>
          </div>
        </TableCell>
      </TableRow>)}
    </TableBody>
  </Table>;
}
