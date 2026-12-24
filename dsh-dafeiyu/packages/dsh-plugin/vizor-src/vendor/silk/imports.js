// Loads three.js as a module, hands it to the HUD scripts on window, then runs them in order.
// The HUD scripts are classic scripts on purpose: they share one global scope, so each file can use what the
// files before it declared (the scene, the core, the skins...) without a bundler. Order matters.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
