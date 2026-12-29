/**
 * Mock for $app/state in vitest
 * Used when testing components that import from the engine package
 */

// Plain objects, not stores: $app/state exposes reactive state read directly
export const page = {
  url: new URL("http://localhost:5173"),
  params: {},
  route: { id: "/" },
  status: 200,
  error: null,
  data: {},
  form: null,
};

export const navigating = null;

export const updated = {
  current: false,
  check: async () => false,
};
