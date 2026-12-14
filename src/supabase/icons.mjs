// Decorative only. The button text supplies the accessible name.
const shapes = {
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7 3v4m10-4v4M3 10h18M8 15h2m4 0h2"/>',
  report: '<path d="M3 3v17h18M8 15v-4m5 4V5m5 10V8"/>',
  entry: '<path d="m4 16 12-12q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4M13 21h8"/>',
  management: '<path d="M3 6h4m4 0h10M3 12h11m4 0h3M3 18h4m4 0h10"/><circle cx="9" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>',
  groups: '<circle cx="8" cy="8" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2m1-16a4 4 0 0 1 0 7m2 3q5 1 5 6"/>',
  import: '<path d="M12 16V3m-6 6 6-6 6 6M3 15v4q0 2 2 2h14q2 0 2-2v-4"/>',
  backup: '<path d="M12 3v13m-6-6 6 6 6-6M3 15v4q0 2 2 2h14q2 0 2-2v-4"/>',
  review: '<rect x="4" y="4" width="16" height="17" rx="3"/><path d="M9 3h6v3H9zm-1 10 3 3 5-6"/>',
  refresh: '<path d="M20 9a8.5 8.5 0 1 0 0 6M20 4v5h-5"/>',
  project: '<path d="M3 8V6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2zM3 11h18"/>',
  member: '<circle cx="12" cy="7" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/>',
  system: '<path d="m12 2 9 4v5q-1 7-9 11-8-4-9-11V6zM8 12l3 3 5-6"/>',
  time: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
};
export const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${shapes[name === 'members' ? 'groups' : name]}</svg>`;
