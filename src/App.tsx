import { useState, useMemo, useRef, useEffect, useCallback, Suspense } from 'react';
import type { MutableRefObject } from 'react';
import { Canvas, useFrame, extend } from '@react-three/fiber';
import {
  OrbitControls, Environment, PerspectiveCamera, shaderMaterial,
  Float, Stars, Sparkles, useTexture
} from '@react-three/drei';
import { EffectComposer, Bloom, Vignette, ChromaticAberration } from '@react-three/postprocessing';
import * as THREE from 'three';
import { MathUtils, Vector2 } from 'three';
import * as random from 'maath/random';
import { GestureRecognizer, FilesetResolver } from "@mediapipe/tasks-vision";

type SceneState = 'INTRO' | 'CHAOS' | 'FORMED';

// 6 photos
const photoPaths = Array.from({ length: 6 }, (_, i) => `/photos/${i + 1}.jpg`);

const CONFIG = {
  colors: {
    lights: ['#FF69B4','#FF1493','#FFB6C1','#FF69B4','#FFE4F0','#FF40A0'],
    borders: ['#FFF0F7','#FFE4F0','#E6D0E6','#FFB6C1','#F8E6F8','#FFD0E8','#FFDAB9'],
    giftColors: ['#FF1493','#FF69B4','#CC00AA','#FF40B0'],
    white: '#FFFFFF',
  },
  counts: { foliage: 15000, ornaments: 60, elements: 150, lights: 300 },
  tree: { height: 22, radius: 9 },
};

// Foliage shader — adds uRevealY / uIntro for comet reveal
const FoliageMaterial = shaderMaterial(
  { uTime: 0, uProgress: 0, uRevealY: -999.0, uIntro: 0.0 },
  `uniform float uTime; uniform float uProgress; uniform float uRevealY; uniform float uIntro;
  attribute vec3 aTargetPos; attribute float aRandom;
  varying float vMix;
  float cubicInOut(float t){ return t<0.5?4.0*t*t*t:0.5*pow(2.0*t-2.0,3.0)+1.0; }
  void main(){
    vec3 noise=vec3(sin(uTime*1.5+position.x),cos(uTime+position.y),sin(uTime*1.5+position.z))*0.15;
    float t0=cubicInOut(uProgress);
    float reveal=step(aTargetPos.y,uRevealY);
    float t=mix(t0,reveal,uIntro);
    vec3 finalPos=mix(position,aTargetPos+noise,t);
    vec4 mvPos=modelViewMatrix*vec4(finalPos,1.0);
    float vis=mix(1.0,reveal,uIntro);
    gl_PointSize=(60.0*(1.0+aRandom))/-mvPos.z*vis;
    gl_Position=projectionMatrix*mvPos;
    vMix=t;
  }`,
  `varying float vMix;
  void main(){
    float r=distance(gl_PointCoord,vec2(0.5)); if(r>0.5)discard;
    vec3 col=mix(vec3(0.0,0.2,0.08),vec3(0.95,0.25,0.55),vMix*0.45);
    gl_FragColor=vec4(col*(0.5+vMix*0.9),1.0);
  }`
);
extend({ FoliageMaterial });

// Helper: revealed for a given target height
const isRevealed = (state: SceneState, y: number, revealY: number) =>
  state !== 'INTRO' || revealY > y + 0.5;

// --- Foliage ---
const Foliage = ({ state, revealYRef }: { state: SceneState; revealYRef: MutableRefObject<number> }) => {
  const materialRef = useRef<any>(null);
  const { positions, targetPositions, randoms } = useMemo(() => {
    const count = CONFIG.counts.foliage;
    const positions = new Float32Array(count * 3);
    const targetPositions = new Float32Array(count * 3);
    const randoms = new Float32Array(count);
    const spherePoints = random.inSphere(new Float32Array(count * 3), { radius: 25 }) as Float32Array;
    for (let i = 0; i < count; i++) {
      positions[i*3] = spherePoints[i*3];
      positions[i*3+1] = spherePoints[i*3+1];
      positions[i*3+2] = spherePoints[i*3+2];
      const h = CONFIG.tree.height;
      const y = Math.random()*h - h/2;
      const nr = CONFIG.tree.radius * (1 - (y + h/2)/h);
      const th = Math.random()*Math.PI*2;
      const rr = Math.random()*nr;
      targetPositions[i*3] = rr*Math.cos(th);
      targetPositions[i*3+1] = y;
      targetPositions[i*3+2] = rr*Math.sin(th);
      randoms[i] = Math.random();
    }
    return { positions, targetPositions, randoms };
  }, []);
  useFrame((s, delta) => {
    const m = materialRef.current;
    if (m) {
      m.uTime = s.clock.elapsedTime;
      const target = state === 'CHAOS' ? 0 : 1;
      m.uProgress = MathUtils.damp(m.uProgress, target, 1.5, delta);
      m.uIntro = MathUtils.damp(m.uIntro, state === 'INTRO' ? 1 : 0, 8, delta);
      m.uRevealY = revealYRef.current;
    }
  });
  return (
    <points>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
        <bufferAttribute attach="attributes-aTargetPos" args={[targetPositions, 3]} />
        <bufferAttribute attach="attributes-aRandom" args={[randoms, 1]} />
      </bufferGeometry>
      {/* @ts-ignore */}
      <foliageMaterial ref={materialRef} transparent depthWrite={false} blending={THREE.AdditiveBlending} />
    </points>
  );
};

// --- Photo Ornaments ---
const PhotoOrnaments = ({ state, revealYRef }: { state: SceneState; revealYRef: MutableRefObject<number> }) => {
  const textures = useTexture(photoPaths);
  const count = CONFIG.counts.ornaments;
  const groupRef = useRef<THREE.Group>(null);
  const borderGeo = useMemo(() => new THREE.PlaneGeometry(1.2, 1.5), []);
  const photoGeo = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const data = useMemo(() => new Array(count).fill(0).map((_, i) => {
    const cp = new THREE.Vector3((Math.random()-.5)*70,(Math.random()-.5)*70,(Math.random()-.5)*70);
    const h=CONFIG.tree.height; const y=Math.random()*h-h/2;
    const r=(CONFIG.tree.radius*(1-(y+h/2)/h))+0.5; const th=Math.random()*Math.PI*2;
    return {
      chaosPos: cp, targetPos: new THREE.Vector3(r*Math.cos(th),y,r*Math.sin(th)),
      scale: Math.random()<0.2?2.2:0.8+Math.random()*0.6, weight: 0.8+Math.random()*1.2,
      textureIndex: i%textures.length,
      borderColor: CONFIG.colors.borders[Math.floor(Math.random()*CONFIG.colors.borders.length)],
      currentPos: cp.clone(), wobbleOffset: Math.random()*10, wobbleSpeed: 0.5+Math.random()*0.5,
      rotSpeed: { x:(Math.random()-.5)*1, y:(Math.random()-.5)*1, z:(Math.random()-.5)*1 },
    };
  }), [textures, count]);

  useFrame((s, delta) => {
    if (!groupRef.current) return;
    const time = s.clock.elapsedTime;
    groupRef.current.children.forEach((g, i) => {
      const d = data[i];
      const formed = isRevealed(state, d.targetPos.y, revealYRef.current) && state !== 'CHAOS';
      g.visible = state !== 'INTRO' || revealYRef.current > d.targetPos.y + 0.5;
      d.currentPos.lerp(formed ? d.targetPos : d.chaosPos, delta*(formed?0.8*d.weight:0.5));
      g.position.copy(d.currentPos);
      if (formed) {
        g.lookAt(new THREE.Vector3(d.currentPos.x*2, d.currentPos.y+.5, d.currentPos.z*2));
        (g as THREE.Object3D).rotation.x += Math.sin(time*d.wobbleSpeed+d.wobbleOffset)*0.05;
        (g as THREE.Object3D).rotation.z += Math.cos(time*d.wobbleSpeed*.8+d.wobbleOffset)*0.05;
      } else {
        (g as THREE.Object3D).rotation.x += delta*d.rotSpeed.x;
        (g as THREE.Object3D).rotation.y += delta*d.rotSpeed.y;
        (g as THREE.Object3D).rotation.z += delta*d.rotSpeed.z;
      }
    });
  });

  return (
    <group ref={groupRef}>
      {data.map((d, i) => (
        <group key={i} scale={[d.scale,d.scale,d.scale]}>
          {[1,-1].map((side) => (
            <group key={side} position={[0,0,side*0.015]} rotation={side===-1?[0,Math.PI,0]:[0,0,0]}>
              <mesh geometry={photoGeo}>
                <meshStandardMaterial map={textures[d.textureIndex]} roughness={0.5} metalness={0}
                  emissive="#fff" emissiveMap={textures[d.textureIndex]} emissiveIntensity={1} side={THREE.FrontSide} />
              </mesh>
              <mesh geometry={borderGeo} position={[0,-.15,-.01]}>
                <meshStandardMaterial color={d.borderColor} roughness={0.9} side={THREE.FrontSide} />
              </mesh>
            </group>
          ))}
        </group>
      ))}
    </group>
  );
};

// --- Christmas Elements ---
const ChristmasElements = ({ state, revealYRef }: { state: SceneState; revealYRef: MutableRefObject<number> }) => {
  const count = CONFIG.counts.elements;
  const groupRef = useRef<THREE.Group>(null);
  const boxGeo = useMemo(() => new THREE.BoxGeometry(.8,.8,.8), []);
  const sphGeo = useMemo(() => new THREE.SphereGeometry(.5,16,16), []);
  const data = useMemo(() => new Array(count).fill(0).map(() => {
    const cp=new THREE.Vector3((Math.random()-.5)*60,(Math.random()-.5)*60,(Math.random()-.5)*60);
    const h=CONFIG.tree.height; const y=Math.random()*h-h/2;
    const r=(CONFIG.tree.radius*(1-(y+h/2)/h))*.95; const th=Math.random()*Math.PI*2;
    const color=CONFIG.colors.giftColors[Math.floor(Math.random()*CONFIG.colors.giftColors.length)];
    return { chaosPos:cp, targetPos:new THREE.Vector3(r*Math.cos(th),y,r*Math.sin(th)), color, scale:.6+Math.random()*.5, type:Math.floor(Math.random()*2), currentPos:cp.clone(), rotSpeed:{x:(Math.random()-.5)*2,y:(Math.random()-.5)*2,z:(Math.random()-.5)*2} };
  }), []);
  useFrame((_,delta)=>{
    if (!groupRef.current) return;
    groupRef.current.children.forEach((c,i)=>{
      const d=data[i]; const mesh=c as THREE.Mesh;
      const formed = isRevealed(state, d.targetPos.y, revealYRef.current) && state!=='CHAOS';
      mesh.visible = state!=='INTRO'||revealYRef.current>d.targetPos.y+.5;
      d.currentPos.lerp(formed?d.targetPos:d.chaosPos,delta*1.5);
      mesh.position.copy(d.currentPos);
      mesh.rotation.x+=delta*d.rotSpeed.x; mesh.rotation.y+=delta*d.rotSpeed.y; mesh.rotation.z+=delta*d.rotSpeed.z;
    });
  });
  return (<group ref={groupRef}>{data.map((d,i)=>(
    <mesh key={i} scale={[d.scale,d.scale,d.scale]} geometry={d.type===0?boxGeo:sphGeo}>
      <meshStandardMaterial color={d.color} roughness={.3} metalness={.4} emissive={d.color} emissiveIntensity={.4} />
    </mesh>
  ))}</group>);
};

// --- Fairy Lights ---
const FairyLights = ({ state, revealYRef }: { state: SceneState; revealYRef: MutableRefObject<number> }) => {
  const count = CONFIG.counts.lights;
  const groupRef = useRef<THREE.Group>(null);
  const geo = useMemo(() => new THREE.SphereGeometry(.8,8,8), []);
  const data = useMemo(() => new Array(count).fill(0).map(() => {
    const cp=new THREE.Vector3((Math.random()-.5)*60,(Math.random()-.5)*60,(Math.random()-.5)*60);
    const h=CONFIG.tree.height; const y=Math.random()*h-h/2;
    const r=(CONFIG.tree.radius*(1-(y+h/2)/h))+.3; const th=Math.random()*Math.PI*2;
    return { chaosPos:cp, targetPos:new THREE.Vector3(r*Math.cos(th),y,r*Math.sin(th)), color:CONFIG.colors.lights[Math.floor(Math.random()*CONFIG.colors.lights.length)], speed:2+Math.random()*3, currentPos:cp.clone(), timeOffset:Math.random()*100 };
  }), []);
  useFrame((s,delta)=>{
    if (!groupRef.current) return;
    const time=s.clock.elapsedTime;
    groupRef.current.children.forEach((c,i)=>{
      const d=data[i]; const mesh=c as THREE.Mesh;
      const formed=isRevealed(state,d.targetPos.y,revealYRef.current)&&state!=='CHAOS';
      mesh.visible=state!=='INTRO'||revealYRef.current>d.targetPos.y+.5;
      d.currentPos.lerp(formed?d.targetPos:d.chaosPos,delta*2);
      mesh.position.copy(d.currentPos);
      if (mesh.material)(mesh.material as THREE.MeshStandardMaterial).emissiveIntensity=formed?3+((Math.sin(time*d.speed+d.timeOffset)+1)/2)*5:0;
    });
  });
  return (<group ref={groupRef}>{data.map((d,i)=>(
    <mesh key={i} scale={[.15,.15,.15]} geometry={geo}>
      <meshStandardMaterial color={d.color} emissive={d.color} emissiveIntensity={0} toneMapped={false} />
    </mesh>
  ))}</group>);
};

// --- Top Star ---
const TopStar = ({ state }: { state: SceneState }) => {
  const gr = useRef<THREE.Group>(null);
  const starShape = useMemo(() => {
    const s=new THREE.Shape(); const [o,r,p]=[1.3,.7,5];
    for(let i=0;i<p*2;i++){const rad=i%2===0?o:r;const a=i/(p*2)*Math.PI*2-Math.PI/2;i===0?s.moveTo(rad*Math.cos(a),rad*Math.sin(a)):s.lineTo(rad*Math.cos(a),rad*Math.sin(a));}
    s.closePath(); return s;
  }, []);
  const geo = useMemo(() => new THREE.ExtrudeGeometry(starShape,{depth:.4,bevelEnabled:true,bevelThickness:.1,bevelSize:.1,bevelSegments:3}), [starShape]);
  const mat = useMemo(() => new THREE.MeshStandardMaterial({color:'#FFD700',emissive:'#FF9ECB',emissiveIntensity:2,roughness:.1,metalness:1}), []);
  useFrame((_,delta)=>{
    if (gr.current){
      gr.current.rotation.y+=delta*.5;
      const t=state==='FORMED'?1:0;
      gr.current.scale.lerp(new THREE.Vector3(t,t,t),delta*3);
    }
  });
  return (<group ref={gr} position={[0,CONFIG.tree.height/2+1.8,0]}><Float speed={2} rotationIntensity={.2} floatIntensity={.2}><mesh geometry={geo} material={mat}/></Float></group>);
};

// --- Comet (intro sequence) ---
const Comet = ({ revealYRef, onDone, active }: { revealYRef: MutableRefObject<number>; onDone: () => void; active: boolean }) => {
  const meshRef = useRef<THREE.Mesh>(null);
  const lightRef = useRef<THREE.PointLight>(null);
  const tRef = useRef(0);
  const doneRef = useRef(false);
  const DURATION = 6.5;
  const h = CONFIG.tree.height;

  useFrame((_, delta) => {
    if (!active || doneRef.current) return;
    tRef.current = Math.min(1, tRef.current + delta / DURATION);
    const t = tRef.current;
    const y = -h/2 - 2 + t * (h + 6);
    const normY = (y + h/2) / h;
    const radius = Math.max(0.5, CONFIG.tree.radius * (1 - normY) + 1.2);
    const angle = t * 8 * Math.PI * 2;
    const px = Math.cos(angle) * radius;
    const pz = Math.sin(angle) * radius;
    if (meshRef.current) meshRef.current.position.set(px, y, pz);
    if (lightRef.current) lightRef.current.position.set(px, y, pz);
    revealYRef.current = y + 1.5;
    if (t >= 1 && !doneRef.current) { doneRef.current = true; onDone(); }
  });

  if (!active) return null;
  return (
    <>
      <mesh ref={meshRef}>
        <sphereGeometry args={[0.5, 12, 12]} />
        <meshBasicMaterial color="#FFE4F0" toneMapped={false} />
      </mesh>
      <mesh position={[0,-h/2-2,0]}>
        <sphereGeometry args={[1.2, 8, 8]} />
        <meshBasicMaterial color="#FF69B4" toneMapped={false} transparent opacity={0.0} />
      </mesh>
      <pointLight ref={lightRef} color="#FF69B4" intensity={600} distance={18} />
    </>
  );
};

// --- Experience ---
const Experience = ({ sceneState, rotationSpeed, revealYRef, onIntroDone }: {
  sceneState: SceneState; rotationSpeed: number; revealYRef: MutableRefObject<number>; onIntroDone: () => void;
}) => {
  const controlsRef = useRef<any>(null);
  useFrame(() => {
    if (controlsRef.current) {
      controlsRef.current.setAzimuthalAngle(controlsRef.current.getAzimuthalAngle() + rotationSpeed);
      controlsRef.current.update();
    }
  });
  return (
    <>
      <PerspectiveCamera makeDefault position={[0, 8, 60]} fov={45} />
      <OrbitControls ref={controlsRef} enablePan={false} enableZoom={true} minDistance={30} maxDistance={120}
        autoRotate={rotationSpeed===0 && sceneState==='FORMED'} autoRotateSpeed={0.3} maxPolarAngle={Math.PI/1.7} />
      <color attach="background" args={['#0a0308']} />
      <Stars radius={100} depth={50} count={5000} factor={4} saturation={0.3} fade speed={0.8} />
      <Environment preset="night" background={false} />
      <ambientLight intensity={0.3} color="#2a0d24" />
      <pointLight position={[30,30,30]} intensity={120} color="#FF69B4" />
      <pointLight position={[-30,10,-30]} intensity={60} color="#FF1493" />
      <pointLight position={[0,-20,10]} intensity={40} color="#FFB6C1" />
      <pointLight position={[0,20,0]} intensity={80} color="#FF40A0" />
      <group position={[0,-6,0]}>
        <Foliage state={sceneState} revealYRef={revealYRef} />
        <Comet revealYRef={revealYRef} onDone={onIntroDone} active={sceneState==='INTRO'} />
        <Suspense fallback={null}>
          <PhotoOrnaments state={sceneState} revealYRef={revealYRef} />
          <ChristmasElements state={sceneState} revealYRef={revealYRef} />
          <FairyLights state={sceneState} revealYRef={revealYRef} />
          <TopStar state={sceneState} />
        </Suspense>
        <Sparkles count={800} scale={55} size={10} speed={0.5} opacity={0.5} color="#FF69B4" />
        <Sparkles count={300} scale={30} size={6} speed={0.8} opacity={0.7} color="#FFB6C1" />
      </group>
      <EffectComposer>
        <Bloom luminanceThreshold={0.6} luminanceSmoothing={0.1} intensity={2.5} radius={0.6} mipmapBlur />
        <ChromaticAberration offset={new Vector2(0.0008, 0.0008)} radialModulation={false} modulationOffset={0} />
        <Vignette eskil={false} offset={0.08} darkness={1.4} />
      </EffectComposer>
    </>
  );
};


// --- Gesture types ---
type GestureName = 'finger1'|'finger2'|'finger3'|'finger4'|'Victory'|'ILoveYou'|'Thumb_Up'|'Closed_Fist'|'Open_Palm'|'None';
type MpResults = {
  gestures: { categoryName: string; score: number }[][];
  landmarks: { x: number; y: number; z: number }[][];
};

function deriveGesture(results: MpResults): GestureName {
  if (!results.gestures?.length || !results.landmarks?.length) return 'None';
  const gesture = results.gestures[0][0];
  if (!gesture) return 'None';
  const category = gesture.categoryName;

  // Open_Palm 阈值较低（0.60），其他手势 0.65
  const threshold = category === 'Open_Palm' ? 0.60 : 0.65;
  if (gesture.score < threshold) return 'None';

  if (category === 'Victory') return 'Victory';
  if (category === 'ILoveYou') return 'ILoveYou';
  if (category === 'Thumb_Up') return 'Thumb_Up';
  if (category === 'Closed_Fist') return 'Closed_Fist';
  if (category === 'Open_Palm') return 'Open_Palm';
  if (category === 'Thumb_Down') return 'None';
  const lm = results.landmarks[0];
  const d = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x-b.x, a.y-b.y);
  const wrist = lm[0];
  let count = 0;
  for (const [tip, pip] of [[8,6],[12,10],[16,14],[20,18]] as [number,number][]) {
    if (d(lm[tip], wrist) > d(lm[pip], wrist)) count++;
  }
  return (count >= 1 && count <= 4) ? (`finger${count}` as GestureName) : 'None';
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const GestureController = ({ onGesture, onMove, onStatus, debugMode }: any) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const lastFiredRef = useRef<{ name: GestureName; t: number }>({ name: 'None', t: 0 });

  useEffect(() => {
    let recognizer: GestureRecognizer | null = null;
    let raf = 0;
    let stream: MediaStream | null = null;
    let cancelled = false;

    const loop = () => {
      if (cancelled) return;
      const v = videoRef.current;
      if (recognizer && v && v.videoWidth > 0) {
        const results = recognizer.recognizeForVideo(v, performance.now()) as unknown as MpResults;
        const name = deriveGesture(results);
        const now = performance.now();
        if (name !== 'None') {
          const last = lastFiredRef.current;
          if (name !== last.name || now - last.t > 1500) {
            lastFiredRef.current = { name, t: now };
            onGesture(name);
          }
        } else {
          lastFiredRef.current.name = 'None';
        }
        if (results.landmarks?.length) {
          const speed = (0.5 - results.landmarks[0][0].x) * 0.15;
          onMove(Math.abs(speed) > 0.01 ? speed : 0);
        } else onMove(0);
        if (debugMode) onStatus('DETECTED: ' + (name === 'None' ? 'NO HAND' : name));
      }
      raf = requestAnimationFrame(loop);
    };

    const setup = async () => {
      onStatus('DOWNLOADING AI...');
      try {
        const vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm');
        recognizer = await GestureRecognizer.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
            delegate: 'GPU'
          },
          runningMode: 'VIDEO',
          numHands: 1
        });
        if (cancelled) return;
        onStatus('REQUESTING CAMERA...');
        stream = await navigator.mediaDevices.getUserMedia({ video: true });
        if (cancelled || !videoRef.current) { stream.getTracks().forEach(t => t.stop()); return; }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        onStatus('AI READY: SHOW HAND');
        loop();
      } catch (err: any) {
        onStatus('ERROR: ' + (err.message || 'MODEL FAILED'));
      }
    };

    setup();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach(t => t.stop());
      try { recognizer?.close(); } catch { /* not created */ }
    };
  }, [onGesture, onMove, onStatus, debugMode]);

  return (
    <video ref={videoRef} playsInline muted autoPlay
      style={{ opacity: debugMode ? 0.5 : 0, position: 'fixed', top: 0, right: 0,
        width: debugMode ? '260px' : '1px', zIndex: debugMode ? 100 : -1,
        pointerEvents: 'none', transform: 'scaleX(-1)' }} />
  );
};

// --- HeartsOverlay ---
interface Heart { id: number; left: number; size: number; dur: number; delay: number; }
const HeartsOverlay = ({ active, onDone }: { active: boolean; onDone: () => void }) => {
  const [hearts, setHearts] = useState<Heart[]>([]);
  useEffect(() => {
    if (!active) { setHearts([]); return; }
    setHearts(Array.from({ length: 22 }, (_, i) => ({
      id: i,
      left: 5 + Math.random() * 90,
      size: 20 + Math.random() * 36,
      dur: 2.2 + Math.random() * 1.8,
      delay: Math.random() * 1.2,
    })));
    const t = setTimeout(onDone, 3200);
    return () => clearTimeout(t);
  }, [active, onDone]);
  if (!hearts.length) return null;
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 160, pointerEvents: 'none', overflow: 'hidden' }}>
      {hearts.map(h => (
        <div key={h.id} style={{
          position: 'absolute', bottom: '-60px', left: h.left + '%',
          fontSize: h.size + 'px', lineHeight: 1,
          animation: 'floatHeart ' + h.dur + 's ' + h.delay + 's ease-in forwards',
          willChange: 'transform,opacity',
        }}>❤️</div>
      ))}
    </div>
  );
};

// --- MeteorBurst ---
const MeteorBurst = ({ active, onDone }: { active: boolean; onDone: () => void }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef(0);
  useEffect(() => {
    if (!active || !canvasRef.current) return;
    const cv = canvasRef.current;
    cv.width = window.innerWidth; cv.height = window.innerHeight;
    const ctx2 = cv.getContext('2d')!;
    const cols = ['#FF69B4', '#FF1493', '#FFB6C1', '#FF40A0', '#FFE4F0', '#FF6EC7', '#fff'];
    type P = { x: number; y: number; vx: number; vy: number; r: number; c: string; a: number };
    const cx = cv.width / 2, cy = cv.height / 2;
    const particles: P[] = Array.from({ length: 160 }, () => {
      const angle = Math.random() * Math.PI * 2;
      const speed = 3 + Math.random() * 10;
      return { x: cx, y: cy, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 4,
        r: 2 + Math.random() * 5, c: cols[Math.floor(Math.random() * cols.length)], a: 1 };
    });
    const start = performance.now();
    const draw = () => {
      const elapsed = (performance.now() - start) / 1000;
      ctx2.clearRect(0, 0, cv.width, cv.height);
      let alive = false;
      for (const p of particles) {
        p.x += p.vx; p.y += p.vy; p.vy += 0.18; p.a = Math.max(0, 1 - elapsed / 2.2);
        if (p.a > 0) alive = true;
        ctx2.globalAlpha = p.a;
        ctx2.beginPath(); ctx2.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx2.fillStyle = p.c; ctx2.fill();
        ctx2.shadowColor = p.c; ctx2.shadowBlur = 10;
      }
      ctx2.globalAlpha = 1; ctx2.shadowBlur = 0;
      if (alive) rafRef.current = requestAnimationFrame(draw);
      else onDone();
    };
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [active, onDone]);
  if (!active) return null;
  return <canvas ref={canvasRef} style={{ position: 'fixed', inset: 0, zIndex: 155, pointerEvents: 'none' }} />;
};

// --- PhotoLightbox ---
const PhotoLightbox = ({ src, onClose }: { src: string; onClose: () => void }) => {
  if (!src) return null;
  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(10,3,8,0.85)', backdropFilter: 'blur(14px)', cursor: 'pointer',
      animation: 'fadeInLB 0.3s ease',
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        padding: '16px 16px 50px', borderRadius: '3px',
        background: 'linear-gradient(135deg,#2a0d24,#150616)',
        boxShadow: '0 0 60px rgba(255,105,180,0.55), 0 0 120px rgba(255,20,147,0.25)',
        border: '1px solid rgba(255,105,180,0.3)',
        animation: 'popInLB 0.35s cubic-bezier(0.34,1.56,0.64,1)',
        maxWidth: '80vw',
      }}>
        <img src={src} alt="" style={{ display: 'block', maxWidth: '68vw', maxHeight: '64vh', objectFit: 'contain', borderRadius: '2px' }} />
      </div>
    </div>
  );
};

// --- App ---
export default function GrandTreeApp() {
  const [sceneState, setSceneState] = useState<SceneState>('INTRO');
  const [rotationSpeed, setRotationSpeed] = useState(0);
  const [aiStatus, setAiStatus] = useState('INITIALIZING...');
  const [debugMode, setDebugMode] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState('');
  const [meteorActive, setMeteorActive] = useState(false);
  const [heartsActive, setHeartsActive] = useState(false);
  const revealYRef = useRef<number>(-999);
  const burstTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sceneStateRef = useRef<SceneState>('INTRO');

  useEffect(() => { sceneStateRef.current = sceneState; }, [sceneState]);

  const cancelBurst = useCallback(() => {
    if (burstTimerRef.current) { clearTimeout(burstTimerRef.current); burstTimerRef.current = null; }
  }, []);

  const closeOverlays = useCallback(() => {
    setLightboxSrc('');
    setMeteorActive(false);
    setHeartsActive(false);
  }, []);

  const handleIntroDone = useCallback(() => {
    setSceneState('FORMED');
  }, []);

  const handleGesture = useCallback((name: GestureName) => {
    if (sceneStateRef.current === 'INTRO') return;
    cancelBurst();
    switch (name) {
      case 'Closed_Fist': closeOverlays(); setSceneState('FORMED'); break;
      case 'Open_Palm': closeOverlays(); setSceneState('CHAOS'); break;
      case 'finger1': setLightboxSrc(photoPaths[0]); break;
      case 'finger2': setLightboxSrc(photoPaths[1]); break;
      case 'finger3': setLightboxSrc(photoPaths[2]); break;
      case 'finger4': setLightboxSrc(photoPaths[3]); break;
      case 'Victory': setLightboxSrc(photoPaths[Math.floor(Math.random() * photoPaths.length)]); break;
      case 'ILoveYou': setHeartsActive(true); break;
      case 'Thumb_Up': setMeteorActive(true); break;
    }
  }, [cancelBurst, closeOverlays]);

  const handleMeteorDone = useCallback(() => setMeteorActive(false), []);
  const handleHeartsDone = useCallback(() => setHeartsActive(false), []);

  return (
    <div style={{ width: '100vw', height: '100vh', backgroundColor: '#0a0308', position: 'relative', overflow: 'hidden' }}>
      <style>{`
        @keyframes floatHeart {
          0%   { transform: translateY(0) scale(1); opacity: 1; }
          80%  { opacity: 0.8; }
          100% { transform: translateY(-110vh) scale(1.4); opacity: 0; }
        }
        @keyframes fadeInLB { from { opacity: 0; } to { opacity: 1; } }
        @keyframes popInLB { from { transform: scale(0.7) rotate(-3deg); opacity: 0; }
                             to   { transform: scale(1) rotate(0deg); opacity: 1; } }
      `}</style>

      <div style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0, zIndex: 1 }}>
        <Canvas dpr={[1, 2]} gl={{ toneMapping: THREE.ReinhardToneMapping }} shadows>
          <Experience sceneState={sceneState} rotationSpeed={rotationSpeed}
            revealYRef={revealYRef} onIntroDone={handleIntroDone} />
        </Canvas>
      </div>

      <GestureController onGesture={handleGesture} onMove={setRotationSpeed}
        onStatus={setAiStatus} debugMode={debugMode} />

      <div style={{ position: 'absolute', bottom: '30px', left: '40px', color: '#884466', zIndex: 10, fontFamily: 'monospace', userSelect: 'none' }}>
        <div>
          <p style={{ fontSize: '9px', letterSpacing: '2px', textTransform: 'uppercase', marginBottom: '3px', color: 'rgba(255,105,180,0.4)', margin: 0 }}>Memories</p>
          <p style={{ fontSize: '22px', color: '#FF69B4', fontWeight: 'bold', margin: 0, textShadow: '0 0 15px #FF1493' }}>
            {CONFIG.counts.ornaments} <span style={{ fontSize: '9px', color: 'rgba(255,105,180,0.4)', fontWeight: 'normal' }}>POLAROIDS</span>
          </p>
        </div>
      </div>

      <div style={{ position: 'absolute', bottom: '30px', right: '40px', zIndex: 10, display: 'flex', gap: '10px', alignItems: 'center' }}>
        <button onClick={() => setDebugMode(d => !d)} style={{ padding: '10px 14px',
          background: debugMode ? 'rgba(255,105,180,0.3)' : 'rgba(10,3,8,0.6)',
          border: '1px solid rgba(255,105,180,0.4)', color: '#FF69B4', fontFamily: 'monospace',
          fontSize: '11px', fontWeight: 'bold', cursor: 'pointer', backdropFilter: 'blur(8px)', borderRadius: '4px' }}>
          {debugMode ? 'HIDE DEBUG' : 'DEBUG'}
        </button>
        <button onClick={() => { cancelBurst(); setSceneState(s => s === 'CHAOS' ? 'FORMED' : 'CHAOS'); }} style={{
          padding: '12px 28px', background: 'linear-gradient(135deg,rgba(255,20,147,0.15),rgba(255,105,180,0.1))',
          border: '1px solid rgba(255,105,180,0.5)', color: '#FFB6C1', fontFamily: 'serif',
          fontSize: '13px', letterSpacing: '3px', textTransform: 'uppercase', cursor: 'pointer',
          backdropFilter: 'blur(8px)', borderRadius: '4px', boxShadow: '0 0 20px rgba(255,20,147,0.2)',
          textShadow: '0 0 10px rgba(255,105,180,0.8)' }}>
          {sceneState === 'CHAOS' ? '✦ Assemble' : '✦ Disperse'}
        </button>
      </div>

      <div style={{ position: 'absolute', top: '20px', left: '50%', transform: 'translateX(-50%)', zIndex: 10,
        color: aiStatus.includes('ERROR') ? '#FF1493' : 'rgba(255,105,180,0.4)',
        fontSize: '9px', letterSpacing: '2px', background: 'rgba(10,3,8,0.6)', padding: '4px 10px',
        borderRadius: '3px', fontFamily: 'monospace', backdropFilter: 'blur(4px)',
        border: '1px solid rgba(255,105,180,0.1)', whiteSpace: 'nowrap' }}>
        {aiStatus}
      </div>

      <PhotoLightbox src={lightboxSrc} onClose={() => setLightboxSrc('')} />
      <MeteorBurst active={meteorActive} onDone={handleMeteorDone} />
      <HeartsOverlay active={heartsActive} onDone={handleHeartsDone} />
    </div>
  );
}
