import { ValidationError } from "./errors.js";

export function titleCase(input: string): string {
  if (input.trim().length === 0) {
    throw new ValidationError("E_EMPTY_INPUT", "input must not be empty");
  }
  return input
    .trim()
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

export function truncate(input: string, max: number): string {
  if (input.trim().length === 0) {
    throw new ValidationError("E_EMPTY_INPUT", "input must not be empty");
  }
  if (input.length <= max) {
    return input;
  }
  return `${input.slice(0, Math.max(0, max - 1))}…`;
}

export function slugify(input: string): string {
  if (input.trim().length === 0) {
    throw new ValidationError("E_EMPTY_INPUT", "input must not be empty");
  }
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}