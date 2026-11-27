let active = false;

export function setMaintenanceLock(value: boolean): void {
  active = value;
}

export function maintenanceLockActive(): boolean {
  return active;
}
