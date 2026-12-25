// Every request works on a private copy of the accepted state, in which a field
// is copied when it is first touched, instead of a decoded copy of the save.
// Handlers must therefore not write to values from readDraftField() and its
// kind: those still belong to the accepted state.
//
// Requests named here get the whole save decoded, as all of them once did.
export const wholeRequests = new Set([])
