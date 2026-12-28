/** Zero, negative, fractional and `NaN` limits would never let work start. */
export function assertLimit(name: string, value: number): void {
  if (value === Infinity || (Number.isInteger(value) && value >= 1)) return;
  throw new RangeError(`${name} must be a whole number from 1, or Infinity. Got ${value}.`);
}
