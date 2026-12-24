"use strict";
function createMotionPlayer(options) {
  const { container, getManifest, resolveUrl = src => src, isActive = () => true, onState = () => {} } = options;
  let enabled = false, targetNodeId = null, targetSceneSrc = null, displayedPoseId = null, currentClipId = null, phase = "off";
  let activeActionHost = null, activeActionPlaying = false, activeTransitionPlaying = false, activeFinalActionHost = null, activeSlotPhase = "off", pendingTarget = null;
  let epoch = 0, activeSlot = null, loadingSlot = null, standbySlot = null;
  let choreoIndex = 0, choreoTimer = null, choreoDeadline = 0, choreoRemainingMs = 0, choreoArmed = false;
  let ready = false, activeSrc = "", failedTargetKey = null;
  const cleanupTimers = new Set();
  const failedSrcs = new Set();

  function clearTimers() {
    clearTimeout(choreoTimer); choreoTimer = null;
    choreoDeadline = 0; choreoRemainingMs = 0; choreoArmed = false;
    for (const id of cleanupTimers) clearTimeout(id);
    cleanupTimers.clear();
  }
  function destroySlot(slot) {
    if (!slot) return;
    slot.oncanplay = slot.onended = slot.onerror = slot.onloadeddata = null;
    slot.pause();
    slot.removeAttribute("src");
    slot.load();
    slot.remove();
  }
  function pruneStrays(keep) {
    for (const v of container.querySelectorAll("video")) {
      if (!keep.has(v)) destroySlot(v);
    }
  }
  function makeSlot() {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.setAttribute("aria-hidden", "true");
    container.append(v);
    return v;
  }
  function status() {
    const manifest = getManifest?.();
    const hasClips = !!(manifest && manifest.idles && Object.keys(manifest.idles).length);
    return {
      enabled,
      available: hasClips,
      active: phase !== "off" && !!activeSlot && ready,
      phase,
      nodeId: targetNodeId,
      pendingNodeId: pendingTarget?.nodeId ?? null,
      poseId: displayedPoseId,
      clipId: currentClipId,
      src: activeSrc,
      ready,
      videoCount: container.querySelectorAll("video").length,
    };
  }
  function emit() {
    onState(status());
  }
  function stop(keepTarget = false) {
    epoch++;
    clearTimers();
    destroySlot(activeSlot); activeSlot = null;
    destroySlot(loadingSlot); loadingSlot = null;
    destroySlot(standbySlot); standbySlot = null;
    pruneStrays(new Set());
    if (!keepTarget) {
      targetNodeId = null;
      targetSceneSrc = null;
      failedTargetKey = null;
    }
    displayedPoseId = null;
    activeActionHost = null;
    activeActionPlaying = false;
    activeTransitionPlaying = false;
    activeFinalActionHost = null;
    activeSlotPhase = "off";
    pendingTarget = null;
    currentClipId = null;
    activeSrc = "";
    phase = "off";
    ready = false;
    emit();
  }
  function preload(clip) {
    if (!clip || !clip.src || failedSrcs.has(clip.src)) return null;
    const url = resolveUrl(clip.src);
    if (standbySlot && standbySlot.dataset.src === url && standbySlot.error === null) return standbySlot;
    destroySlot(standbySlot);
    const v = makeSlot();
    v.dataset.src = url;
    v.dataset.motionId = clip.id || "";
    v.loop = false;
    v.src = url;
    v.load();
    standbySlot = v;
    return v;
  }
  function reveal(slot, clip, loop, fadeMs, myEpoch, commitPoseId, onEnded, onPlayFail, onReady) {
    if (myEpoch !== epoch) { destroySlot(slot); return; }
    let committed = false;
    const startPlay = () => {
      if (committed) return;
      committed = true;
      slot.oncanplay = slot.onloadeddata = null;
      if (myEpoch !== epoch) { destroySlot(slot); return; }
      slot.loop = !!loop;
      slot.onended = () => {
        if (myEpoch !== epoch || activeSlot !== slot) return;
        onEnded?.();
      };
      const prev = activeSlot;
      if (loadingSlot === slot) loadingSlot = null;
      if (standbySlot === slot) standbySlot = null;
      activeSlot = slot;
      activeSlotPhase = phase;
      if (commitPoseId !== undefined) displayedPoseId = commitPoseId;
      currentClipId = clip.id || null;
      activeSrc = clip.src || "";
      ready = true;
      pruneStrays(new Set([activeSlot, standbySlot, prev].filter(Boolean)));
      container.style.setProperty("--motion-fade", fadeMs + "ms");
      if (prev && prev !== slot) {
        prev.onended = prev.oncanplay = prev.onerror = null;
        prev.className = "behind";
      }
      if (slot.currentTime > 0.05) {
        try { slot.currentTime = 0; } catch {}
      }
      void slot.offsetWidth;
      slot.className = "visible";
      if (prev && prev !== slot) {
        const timer = setTimeout(() => {
          cleanupTimers.delete(timer);
          if (prev !== activeSlot && prev !== standbySlot && prev !== loadingSlot) destroySlot(prev);
        }, fadeMs + 60);
        cleanupTimers.add(timer);
      }
      const started = !!isActive();
      if (started) {
        const p = slot.play();
        if (p && typeof p.catch === "function") {
          p.catch(err => {
            if (myEpoch !== epoch || activeSlot !== slot || !isActive()) return;
            if (err && err.name === "AbortError") return;
            failedSrcs.add(clip.src);
            onPlayFail?.();
          });
        }
      }
      onReady?.(started);
      emit();
    };
    if (slot.readyState >= 2) startPlay();
    else slot.oncanplay = startPlay;
  }
  function loadAndPlay(clip, loop, fadeMs, myEpoch, commitPoseId, onEnded, onError, onReady) {
    if (!clip || !clip.src || failedSrcs.has(clip.src)) {
      onError?.();
      return;
    }
    if (loadingSlot && loadingSlot !== activeSlot) {
      destroySlot(loadingSlot);
      loadingSlot = null;
    }
    const url = resolveUrl(clip.src);
    let slot;
    if (standbySlot && standbySlot.dataset.src === url && standbySlot.error === null) {
      slot = standbySlot;
      standbySlot = null;
    } else {
      slot = makeSlot();
      slot.dataset.src = url;
      slot.dataset.motionId = clip.id || "";
      slot.src = url;
      slot.load();
    }
    loadingSlot = slot;
    slot.onerror = () => {
      if (myEpoch !== epoch) return;
      failedSrcs.add(clip.src);
      if (slot === loadingSlot) loadingSlot = null;
      if (slot === activeSlot) activeSlot = null;
      if (slot === standbySlot) standbySlot = null;
      destroySlot(slot);
      onError?.();
    };
    reveal(slot, clip, loop, fadeMs, myEpoch, commitPoseId, onEnded, onError, onReady);
  }
  function findTransitionPath(manifest, fromPose, toPose, maxHops) {
    if (!fromPose || !toPose || fromPose === toPose || !manifest?.transitions) return null;
    const limit = maxHops || Math.max(6, Object.keys(manifest.idles || {}).length + 2);
    const adj = new Map();
    for (const [key, clip] of Object.entries(manifest.transitions)) {
      if (!clip || !clip.src || failedSrcs.has(clip.src)) continue;
      const parts = key.split("->");
      if (parts.length !== 2) continue;
      const [u, v] = parts;
      if (!adj.has(u)) adj.set(u, []);
      adj.get(u).push({ toPose: v, clip });
    }
    const queue = [{ pose: fromPose, chain: [] }];
    const visited = new Set([fromPose]);
    while (queue.length) {
      const cur = queue.shift();
      const edges = adj.get(cur.pose);
      if (!edges) continue;
      for (const edge of edges) {
        if (visited.has(edge.toPose)) continue;
        const nextChain = cur.chain.concat(edge);
        if (edge.toPose === toPose) return nextChain;
        if (nextChain.length < limit) {
          visited.add(edge.toPose);
          queue.push({ pose: edge.toPose, chain: nextChain });
        }
      }
    }
    return null;
  }
  function scheduleChoreography(nodeId, myEpoch, overrideMs) {
    clearTimeout(choreoTimer); choreoTimer = null;
    if (choreoArmed) return;
    const manifest = getManifest?.();
    const steps = manifest?.choreography?.[nodeId];
    if (!Array.isArray(steps) || steps.length < 2 || !isActive() || phase !== "idle") return;
    const step = steps[choreoIndex % steps.length];
    if (!step || step.pose !== displayedPoseId) return;
    const nextStep = steps[(choreoIndex + 1) % steps.length];
    const nextTrans = nextStep?.transition ? manifest.transitions?.[nextStep.transition] : null;
    const nextAct = nextStep?.action ? manifest.actions?.[nextStep.action] : null;
    const nextClip = nextTrans || nextAct;
    if (!nextClip || failedSrcs.has(nextClip.src)) return;
    const clipSec = (activeSlot && Number.isFinite(activeSlot.duration) && activeSlot.duration > 0.5)
      ? activeSlot.duration : (manifest.idles?.[displayedPoseId]?.duration_sec || 4);
    let loops;
    if (Array.isArray(step.random_sec) && step.random_sec.length >= 2) {
      const minSec = Math.max(clipSec, Number(step.random_sec[0]) || 120);
      const maxSec = Math.max(minSec, Number(step.random_sec[1]) || minSec);
      const minLoops = Math.max(1, Math.round(minSec / clipSec));
      const maxLoops = Math.max(minLoops, Math.round(maxSec / clipSec));
      loops = minLoops + Math.floor(Math.random() * (maxLoops - minLoops + 1));
    } else {
      loops = Math.max(1, step.loops || 3);
    }
    const delayMs = overrideMs > 0 ? overrideMs : Math.max(900, Math.round(clipSec * (loops - 0.18) * 1000));
    choreoDeadline = Date.now() + delayMs;
    choreoRemainingMs = 0;
    choreoTimer = setTimeout(() => {
      choreoTimer = null;
      choreoDeadline = 0;
      if (myEpoch !== epoch || !isActive() || !activeSlot || phase !== "idle") return;
      choreoArmed = true;
      preload(nextClip);
      // Finish the current loop cycle naturally at the exact seam frame, then hand off.
      activeSlot.loop = false;
      activeSlot.onended = () => {
        if (myEpoch !== epoch || !isActive()) return;
        choreoArmed = false;
        choreoIndex = (choreoIndex + 1) % steps.length;
        if (nextAct) {
          playOneShot(nodeId, nextAct, myEpoch, true);
        } else {
          const afterStep = steps[(choreoIndex + 1) % steps.length];
          const afterPose = afterStep?.pose || nodeId;
          playTransitionChain(nodeId, [{ toPose: afterPose, clip: nextTrans }], null, myEpoch, true);
        }
      };
    }, delayMs);
  }
  function matchesScene(nodeId, clip, sceneSrc) {
    if (!sceneSrc) return true;
    const expected = clip.scene || ("scenes/pose-" + nodeId.replace("_", "-") + ".webp");
    return sceneSrc === expected;
  }
  function routeFromPose(nodeId, sceneSrc, fromPose) {
    const manifest = getManifest?.();
    const idleClip = nodeId ? manifest?.idles?.[nodeId] : null;
    const actionClip = !idleClip && nodeId ? manifest?.actions?.[nodeId] : null;
    const targetClip = idleClip || actionClip;
    const destPose = actionClip ? (actionClip.hostPose || nodeId) : nodeId;
    if (!enabled || !nodeId || !targetClip || !manifest?.idles?.[destPose] || !matchesScene(nodeId, targetClip, sceneSrc)) {
      stop(false);
      return;
    }
    const myEpoch = ++epoch;
    clearTimeout(choreoTimer); choreoTimer = null;
    choreoDeadline = 0; choreoRemainingMs = 0; choreoArmed = false;
    activeTransitionPlaying = false;
    activeActionHost = null;
    activeActionPlaying = false;
    activeFinalActionHost = null;
    destroySlot(standbySlot); standbySlot = null;
    targetNodeId = nodeId;
    targetSceneSrc = sceneSrc || null;
    failedTargetKey = null;
    choreoIndex = 0;
    if (!actionClip && fromPose && fromPose === destPose && activeSlot && ready) {
      enterIdle(nodeId, destPose, 90, myEpoch);
      return;
    }
    const chain = fromPose && fromPose !== destPose ? findTransitionPath(manifest, fromPose, destPose) : null;
    if (chain && chain.length) {
      playTransitionChain(nodeId, chain, actionClip, myEpoch, false);
    } else if (actionClip && !failedSrcs.has(actionClip.src)) {
      playOneShot(nodeId, actionClip, myEpoch, false);
    } else {
      enterIdle(nodeId, destPose, activeSlot && ready ? 320 : 180, myEpoch);
    }
  }
  function flushPending(fromPose) {
    if (!pendingTarget) return false;
    const next = pendingTarget;
    pendingTarget = null;
    routeFromPose(next.nodeId, next.sceneSrc, fromPose);
    return true;
  }
  function enterIdle(nodeId, poseId, fadeMs, myEpoch) {
    const manifest = getManifest?.();
    const clip = manifest?.idles?.[poseId];
    if (!clip || failedSrcs.has(clip.src)) {
      failedTargetKey = nodeId + "|" + (targetSceneSrc || "");
      stop(true);
      return;
    }
    choreoArmed = false;
    choreoRemainingMs = 0;
    activeActionHost = null;
    activeActionPlaying = false;
    activeTransitionPlaying = false;
    activeFinalActionHost = null;
    phase = "idle";
    loadAndPlay(
      clip, true, fadeMs, myEpoch, poseId,
      null,
      () => {
        if (myEpoch === epoch) {
          failedTargetKey = nodeId + "|" + (targetSceneSrc || "");
          stop(true);
        }
      },
      () => { if (myEpoch === epoch) scheduleChoreography(targetNodeId || nodeId, myEpoch, 0); }
    );
  }
  function playOneShot(nodeId, actionClip, myEpoch, advanceChoreo) {
    const manifest = getManifest?.();
    const hostPose = actionClip?.hostPose || displayedPoseId || nodeId;
    const destIdle = manifest?.idles?.[hostPose];
    if (!destIdle) { stop(true); return; }
    choreoArmed = false;
    choreoRemainingMs = 0;
    activeTransitionPlaying = false;
    activeFinalActionHost = null;
    activeActionHost = hostPose;
    activeActionPlaying = false;
    phase = "action";
    emit();
    const finish = fadeMs => {
      if (myEpoch !== epoch) return;
      activeActionHost = null;
      activeActionPlaying = false;
      displayedPoseId = hostPose;
      if (flushPending(hostPose)) return;
      const curNode = targetNodeId || nodeId;
      if (advanceChoreo) {
        const steps = manifest?.choreography?.[curNode];
        if (Array.isArray(steps) && steps.length) choreoIndex = (choreoIndex + 1) % steps.length;
      }
      enterIdle(curNode, hostPose, fadeMs, myEpoch);
    };
    loadAndPlay(
      actionClip, false, 90, myEpoch, hostPose,
      () => finish(90),
      () => finish(180),
      started => { if (myEpoch === epoch && started) activeActionPlaying = true; }
    );
    if (myEpoch === epoch) preload(destIdle);
  }
  function playTransitionChain(nodeId, chain, finalActionClip, myEpoch, advanceChoreo) {
    const manifest = getManifest?.();
    if (!Array.isArray(chain) || !chain.length) {
      if (finalActionClip) playOneShot(nodeId, finalActionClip, myEpoch, advanceChoreo);
      else enterIdle(nodeId, nodeId, 180, myEpoch);
      return;
    }
    const finalPose = chain[chain.length - 1].toPose;
    const destIdle = manifest?.idles?.[finalPose];
    if (!destIdle) { stop(true); return; }
    choreoArmed = false;
    choreoRemainingMs = 0;
    activeActionHost = null;
    activeActionPlaying = false;
    activeTransitionPlaying = false;
    activeFinalActionHost = finalActionClip ? (finalActionClip.hostPose || finalPose) : null;
    phase = "transition";
    emit();
    let idx = 0;
    const runHop = () => {
      if (myEpoch !== epoch) return;
      activeTransitionPlaying = false;
      const hop = chain[idx];
      const nextHop = chain[idx + 1];
      const nextPreload = nextHop ? nextHop.clip : (finalActionClip && !failedSrcs.has(finalActionClip.src) ? finalActionClip : destIdle);
      loadAndPlay(
        hop.clip, false, 90, myEpoch, undefined,
        () => {
          if (myEpoch !== epoch) return;
          activeTransitionPlaying = false;
          displayedPoseId = hop.toPose;
          // Finish the current hop cleanly, then re-route immediately if a newer target arrived mid-hop!
          if (flushPending(displayedPoseId)) return;
          idx++;
          if (idx < chain.length) {
            runHop();
          } else {
            activeFinalActionHost = null;
            if (advanceChoreo) {
              const steps = manifest?.choreography?.[targetNodeId || nodeId];
              if (Array.isArray(steps) && steps.length) choreoIndex = (choreoIndex + 1) % steps.length;
            }
            if (finalActionClip && !failedSrcs.has(finalActionClip.src)) {
              playOneShot(targetNodeId || nodeId, finalActionClip, myEpoch, false);
            } else {
              enterIdle(targetNodeId || nodeId, finalPose, 90, myEpoch);
            }
          }
        },
        () => {
          if (myEpoch !== epoch) return;
          activeTransitionPlaying = false;
          activeFinalActionHost = null;
          if (flushPending(displayedPoseId || hop.toPose)) return;
          if (advanceChoreo) {
            const steps = manifest?.choreography?.[targetNodeId || nodeId];
            if (Array.isArray(steps) && steps.length) choreoIndex = (choreoIndex + 1) % steps.length;
          }
          enterIdle(targetNodeId || nodeId, finalPose, 180, myEpoch);
        },
        started => {
          if (myEpoch === epoch && started) activeTransitionPlaying = true;
        }
      );
      if (myEpoch === epoch && nextPreload) preload(nextPreload);
    };
    runHop();
  }
  function playAction(actionKey) {
    if (!enabled || !isActive() || phase !== "idle" || !activeSlot || !ready) return false;
    const manifest = getManifest?.();
    const actClip = actionKey ? manifest?.actions?.[actionKey] : null;
    if (!actClip || !actClip.src || failedSrcs.has(actClip.src)) return false;
    if (actClip.hostPose && displayedPoseId !== actClip.hostPose) return false;
    const myEpoch = ++epoch;
    clearTimeout(choreoTimer); choreoTimer = null;
    choreoDeadline = 0; choreoRemainingMs = 0; choreoArmed = false;
    pendingTarget = null;
    destroySlot(standbySlot); standbySlot = null;
    playOneShot(targetNodeId || actClip.hostPose, actClip, myEpoch, false);
    return true;
  }
  function setTarget(nodeId, shouldEnable, sceneSrc) {
    const wasEnabled = enabled;
    enabled = !!shouldEnable;
    if (!wasEnabled && enabled) {
      failedSrcs.clear();
      failedTargetKey = null;
    }
    const manifest = getManifest?.();
    const idleClip = nodeId ? manifest?.idles?.[nodeId] : null;
    const actionClip = !idleClip && nodeId ? manifest?.actions?.[nodeId] : null;
    const targetClip = idleClip || actionClip;
    const destPose = actionClip ? (actionClip.hostPose || nodeId) : nodeId;
    if (!enabled || !nodeId || !targetClip || !manifest?.idles?.[destPose] || !matchesScene(nodeId, targetClip, sceneSrc)) {
      stop(false);
      return;
    }
    const normSrc = sceneSrc || null;
    const nextKey = nodeId + "|" + (sceneSrc || "");
    if (failedTargetKey === nextKey && phase === "off") return;
    if (targetNodeId === nodeId && targetSceneSrc === normSrc && !pendingTarget && phase !== "off" && (activeSlot || loadingSlot)) return;
    if (pendingTarget && pendingTarget.nodeId === nodeId && pendingTarget.sceneSrc === normSrc) return;

    // Preserve finalActionClip across the ENTIRE multi-hop chain (including between-hop loading gaps)
    // when backend times out a one-shot action back to its own hostPose!
    if (phase === "transition" && !actionClip && activeFinalActionHost && destPose === activeFinalActionHost && (activeSlot || loadingSlot)) {
      targetNodeId = nodeId;
      targetSceneSrc = normSrc;
      pendingTarget = null;
      emit();
      return;
    }

    // Never chop an already-playing transition hop: keep a single pendingTarget and re-route when this hop ends.
    if (phase === "transition" && activeTransitionPlaying && activeSlot && ready) {
      if (targetNodeId === nodeId && targetSceneSrc === normSrc) {
        pendingTarget = null;
      } else {
        pendingTarget = { nodeId, sceneSrc: normSrc };
      }
      emit();
      return;
    }

    // Never chop an already-playing complete one-shot action: return smoothly to hostPose, or queue a single pendingTarget.
    // An unstarted loading action (activeActionPlaying === false) can still be cancelled cleanly.
    if (phase === "action" && activeActionPlaying && activeSlot && ready) {
      if (!actionClip && activeActionHost === destPose) {
        targetNodeId = nodeId;
        targetSceneSrc = normSrc;
        pendingTarget = null;
        choreoIndex = 0;
        emit();
        return;
      }
      if (targetNodeId === nodeId && targetSceneSrc === normSrc) {
        pendingTarget = null;
        emit();
        return;
      }
      pendingTarget = { nodeId, sceneSrc: normSrc };
      emit();
      return;
    }

    // Already seamlessly idling on the exact destination pose (do NOT re-roll running random choreography timer).
    if (phase === "idle" && !actionClip && displayedPoseId === destPose && activeSlot && ready && !loadingSlot) {
      const sameNode = targetNodeId === nodeId;
      targetNodeId = nodeId;
      targetSceneSrc = normSrc;
      pendingTarget = null;
      if (!sameNode) choreoIndex = 0;
      if (!choreoTimer && !choreoArmed) scheduleChoreography(nodeId, epoch, 0);
      emit();
      return;
    }

    const canTransition = phase === "idle" && !loadingSlot && !!activeSlot && ready && !!displayedPoseId && displayedPoseId !== destPose;
    pendingTarget = null;
    routeFromPose(nodeId, normSrc, canTransition ? displayedPoseId : null);
  }
  function setActive(running) {
    if (!activeSlot) return;
    if (running) {
      const myEpoch = epoch;
      const slot = activeSlot;
      const p = slot.play();
      if (p && typeof p.catch === "function") {
        p.catch(err => {
          if (myEpoch !== epoch || activeSlot !== slot || !isActive()) return;
          if (err && err.name === "AbortError") return;
          if (activeSrc) failedSrcs.add(activeSrc);
          failedTargetKey = targetNodeId + "|" + (targetSceneSrc || "");
          stop(true);
        });
      }
      if (phase === "action" && activeSlotPhase === "action" && !loadingSlot) activeActionPlaying = true;
      if (phase === "transition" && activeSlotPhase === "transition" && !loadingSlot) activeTransitionPlaying = true;
      if (phase === "idle" && targetNodeId && !choreoTimer && !choreoArmed) {
        scheduleChoreography(targetNodeId, epoch, choreoRemainingMs);
      }
    } else {
      if (choreoTimer && choreoDeadline > 0) {
        choreoRemainingMs = Math.max(400, choreoDeadline - Date.now());
      }
      clearTimeout(choreoTimer); choreoTimer = null;
      choreoDeadline = 0;
      activeSlot.pause();
      if (standbySlot) standbySlot.pause();
    }
  }
  return { setTarget, playAction, setActive, stop: () => stop(false), status };
}
