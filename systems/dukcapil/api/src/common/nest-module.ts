import { Module, type ModuleMetadata, type Type } from "@nestjs/common";

export function isConstructable(value: unknown): value is Type<unknown> {
  if (typeof value !== "function") return false;
  try {
    Reflect.construct(Object, [], value);
    return true;
  } catch {
    return false;
  }
}

export function defineModule(name: string, metadata: ModuleMetadata): Type<unknown> {
  const token = function moduleToken(): void {};
  Object.defineProperty(token, "name", { value: name, configurable: true });
  Module(metadata)(token);
  if (!isConstructable(token)) {
    throw new TypeError(`Nest module token ${name} is not constructable`);
  }
  return token;
}
