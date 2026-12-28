// Routine mounted telemetry retains Store's existing deferral. New durable
// achievement facts or consumed snack assets commit in the same request.
export function mountActionPersistence(options) {
    const previous = options.persistWhen
    return {
        ...options,
        persistWhen: (draft, base) =>
            (draft.mountNoFoodProgress?.revision ?? 0) !== (base.mountNoFoodProgress?.revision ?? 0) ||
            (draft.mountSnackRevision ?? 0) !== (base.mountSnackRevision ?? 0) ||
            (previous ? previous(draft, base) : false),
    }
}
