export function isComposingKey(e) {
  return e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229 ||
    e.nativeEvent?.keyCode === 229 || e.key === 'Process';
}
