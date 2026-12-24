import React from 'react';

// Four fading curves sharing one sequential, gently returning highlight.
// No continuous closed box, no sharp dashed running dots.
export function TechCorners({reduced=false}) {
  return (
    <div className={`vizor-perimeter${reduced ? ' is-reduced' : ''}`} aria-hidden="true">
      <svg className="perimeter-svg" viewBox="0 0 1000 700" preserveAspectRatio="none" fill="none">
        <defs>
          {/* Top-left: fades into top edge and left edge */}
          <linearGradient id="vexFadeTL" x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#8fa2b2" stopOpacity="0"/>
            <stop offset="28%" stopColor="#9db4c7" stopOpacity="0.45"/>
            <stop offset="68%" stopColor="#dce9f4" stopOpacity="0.95"/>
            <stop offset="100%" stopColor="#8fa2b2" stopOpacity="0"/>
          </linearGradient>

          {/* Top-right */}
          <linearGradient id="vexFadeTR" x1="100%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" stopColor="#8fa2b2" stopOpacity="0"/>
            <stop offset="28%" stopColor="#9db4c7" stopOpacity="0.45"/>
            <stop offset="68%" stopColor="#dce9f4" stopOpacity="0.95"/>
            <stop offset="100%" stopColor="#8fa2b2" stopOpacity="0"/>
          </linearGradient>

          {/* Bottom-left: prominent luminous arc matching the VEX reference */}
          <linearGradient id="vexFadeBL" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#9db4c7" stopOpacity="0"/>
            <stop offset="24%" stopColor="#a9c2d8" stopOpacity="0.55"/>
            <stop offset="62%" stopColor="#ffffff" stopOpacity="1"/>
            <stop offset="88%" stopColor="#bed7eb" stopOpacity="0.4"/>
            <stop offset="100%" stopColor="#8fa2b2" stopOpacity="0"/>
          </linearGradient>

          {/* Bottom-right */}
          <linearGradient id="vexFadeBR" x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#8fa2b2" stopOpacity="0"/>
            <stop offset="26%" stopColor="#9db4c7" stopOpacity="0.45"/>
            <stop offset="66%" stopColor="#e4eff8" stopOpacity="0.9"/>
            <stop offset="100%" stopColor="#8fa2b2" stopOpacity="0"/>
          </linearGradient>

          {/* Soft ambient corner haze */}
          <radialGradient id="vexHazeBL" cx="12%" cy="88%" r="42%">
            <stop offset="0%" stopColor="#5d7890" stopOpacity="0.22"/>
            <stop offset="45%" stopColor="#3b4f62" stopOpacity="0.08"/>
            <stop offset="100%" stopColor="#1a2530" stopOpacity="0"/>
          </radialGradient>
          <radialGradient id="vexHazeTR" cx="88%" cy="14%" r="38%">
            <stop offset="0%" stopColor="#4c6377" stopOpacity="0.14"/>
            <stop offset="55%" stopColor="#2c3a47" stopOpacity="0.04"/>
            <stop offset="100%" stopColor="#1a2530" stopOpacity="0"/>
          </radialGradient>

          <radialGradient id="vexSoftLight">
            <stop offset="0" stopColor="white" stopOpacity="1"/>
            <stop offset=".18" stopColor="white" stopOpacity="1"/>
            <stop offset=".4" stopColor="white" stopOpacity=".8"/>
            <stop offset=".65" stopColor="white" stopOpacity=".38"/>
            <stop offset=".85" stopColor="white" stopOpacity=".1"/>
            <stop offset="1" stopColor="white" stopOpacity="0"/>
          </radialGradient>
          {[0,1,2,3].map(i => (
            <mask key={i} id={`vexSoftMask${i}`} maskUnits="userSpaceOnUse" x="-120" y="-100" width="1240" height="900" style={{maskType:'luminance'}}>
              <circle r="24" fill="url(#vexSoftLight)">
                {!reduced && <animateMotion path={i % 2 === 0 ? 'M 0 220 H 36 C 70 220 80 210 100 183 L 230 24' : 'M 0 490 H 36 C 70 490 80 500 100 527 L 230 676'} dur="64s" begin={`${-[0,16,48,32][i]}s`} repeatCount="indefinite" calcMode="linear" keyPoints="0;1;0;0" keyTimes="0;.125;.25;1"/>}
                {!reduced && <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;.02;.23;.25;1" dur="64s" begin={`${-[0,16,48,32][i]}s`} repeatCount="indefinite"/>}
              </circle>
            </mask>
          ))}
        </defs>

        {/* Ambient atmospheric haze */}
        <rect x="0" y="380" width="460" height="320" fill="url(#vexHazeBL)"/>
        <rect x="580" y="0" width="420" height="320" fill="url(#vexHazeTR)"/>

        {/* Four distinct corner curves following the VEX inward arch */}
        {/* Top-Left */}
        <path className="corner-path corner-tl-base" d="M 0 220 H 36 C 70 220 80 210 100 183 L 230 24" stroke="url(#vexFadeTL)" vectorEffect="non-scaling-stroke"/>
        <path className="corner-path corner-tl-glow" d="M 0 220 H 36 C 70 220 80 210 100 183 L 230 24" stroke="url(#vexFadeTL)" vectorEffect="non-scaling-stroke"/>

        {/* Top-Right */}
        <path className="corner-path corner-tr-base" d="M 1000 220 H 964 C 930 220 920 210 900 183 L 770 24" stroke="url(#vexFadeTR)" vectorEffect="non-scaling-stroke"/>
        <path className="corner-path corner-tr-glow" d="M 1000 220 H 964 C 930 220 920 210 900 183 L 770 24" stroke="url(#vexFadeTR)" vectorEffect="non-scaling-stroke"/>

        {/* Bottom-Left (strongest luminous curve as in reference) */}
        <path className="corner-path corner-bl-base" d="M 0 490 H 36 C 70 490 80 500 100 527 L 230 676" stroke="url(#vexFadeBL)" vectorEffect="non-scaling-stroke"/>
        <path className="corner-path corner-bl-glow" d="M 0 490 H 36 C 70 490 80 500 100 527 L 230 676" stroke="url(#vexFadeBL)" vectorEffect="non-scaling-stroke"/>

        {/* Bottom-Right */}
        <path className="corner-path corner-br-base" d="M 1000 490 H 964 C 930 490 920 500 900 527 L 770 676" stroke="url(#vexFadeBR)" vectorEffect="non-scaling-stroke"/>
        <path className="corner-path corner-br-glow" d="M 1000 490 H 964 C 930 490 920 500 900 527 L 770 676" stroke="url(#vexFadeBR)" vectorEffect="non-scaling-stroke"/>

        {[false, true].map((right, side) => (
          <g key={String(right)} transform={right ? 'translate(1000 0) scale(-1 1)' : undefined} className="corner-travel">
            {['M 0 220 H 36 C 70 220 80 210 100 183 L 230 24', 'M 0 490 H 36 C 70 490 80 500 100 527 L 230 676'].map((d, row) => (
              <g key={d} mask={`url(#vexSoftMask${side*2+row})`}>
                <path d={d} stroke="#c4e6ff" strokeWidth="6" className="corner-travel-halo" vectorEffect="non-scaling-stroke"/>
                <path d={d} stroke="#ffffff" strokeWidth="2.6" vectorEffect="non-scaling-stroke"/>
              </g>
            ))}
          </g>
        ))}
      </svg>
      <div className="corner-detail detail-eq refined-pulse instrument-v2">
        <span className="detail-label">SIGNAL / ARRAY</span>
        <svg width="168" height="48" viewBox="0 0 168 48">
          <defs><linearGradient id="arrayFade"><stop stopColor="#d9efff" stopOpacity="0"/><stop offset=".5" stopColor="#d9efff" stopOpacity=".9"/><stop offset="1" stopColor="#d9efff" stopOpacity="0"/></linearGradient></defs>
          <path d="M0 5H168M0 43H168" stroke="url(#arrayFade)" opacity=".4"/>
          {Array.from({length:9},(_,i)=><rect key={i} className="array-cell" x={9+i*18} y={24-(5+Math.sin(i*1.9)**2*24)/2} width="3" height={5+Math.sin(i*1.9)**2*24} rx="1" fill="currentColor" stroke="none" style={{animationDelay:`${-i*.17}s`}}/>)}
          
        </svg>
        <small>VIZOR · SIGNAL ARRAY</small>
      </div>
      <div className="corner-detail detail-radar refined-orbit instrument-v2">
        <svg width="72" height="72" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="43" opacity=".3" strokeDasharray="1 6"/>
          <g className="field-ring"><path d="M50 12A38 38 0 0 1 88 50 M50 88A38 38 0 0 1 12 50" strokeWidth="1.7"/><circle cx="88" cy="50" r="2.3" fill="#ecf8ff" stroke="none"/></g>
          
          
          <circle className="field-core" cx="50" cy="50" r="4" fill="#e8f4ff" stroke="none"/>
        </svg>
        <div><span className="detail-label">FIELD / ENGINE</span><small>NEURAL MOTION</small></div>
      </div>
      <div className="corner-detail detail-signature"><span className="detail-label">VIZOR / NEURAL SPACE</span><small>INTERFACE DESIGN · SYSTEM FIELD</small><i/></div>
    </div>
  );
}
