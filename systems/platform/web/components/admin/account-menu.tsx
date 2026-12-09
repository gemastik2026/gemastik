"use client";

import { LogOut, UserRound } from "lucide-react";
import { logout } from "@/lib/auth/actions";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function AccountMenu({ actor }: { actor: { name: string; email: string } }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" aria-label={`Menu akun ${actor.name}`} />}
      >
        <span className="grid size-8 place-items-center rounded-full bg-accent text-primary">
          <UserRound aria-hidden="true" />
        </span>
        <span className="hidden max-w-48 truncate text-left lg:block">{actor.name}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="min-w-0">
            <span className="block truncate">{actor.name}</span>
            <span className="block truncate text-xs font-normal text-muted-foreground">
              {actor.email}
            </span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <form action={logout}>
          <Button type="submit" variant="ghost" className="w-full justify-start">
            <LogOut aria-hidden="true" />
            Keluar
          </Button>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
