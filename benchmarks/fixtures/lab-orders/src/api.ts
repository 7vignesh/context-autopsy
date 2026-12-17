import { config } from "./config.js";

export function buildUrl(path: string): string {
  return `/api/${config.apiVersion}/${path}`;
}

export function customersUrl(): string {
  return buildUrl("customers");
}