// WebGPU 渲染器：3D 纹理光线步进 + 实例化土块 + 粒子 + 色调映射
(function (A) {
  'use strict';
  const C = A.cfg, W = A.world, SH = A.shaders;
  const NX = W.NX, NY = W.NY, NZ = W.NZ;
  const G = (A.gfx = { ready: false, error: null });

  let device, ctx, format, canvas;
  const udata = new Float32Array(96);
  const SMAP = 2048, sdata = new Float32Array(20);
  let shadowTex, shadowView, shadowSampler, sbuf, bglS, bgS, pipeShadow;
  let ubuf, sampler, vol0, vol1, vol2, vol3, vol4, coarseTex, bgl0, bg0, bgl1, bg1;
  let hdrTex = null, depthTex = null, distTex = null, hdrView, depthView, distView, bglPost, bgPost, postSampler, postBuf;
  const pdata = new Float32Array(4);
  let pipeMarch, pipeFrag, pipePart, pipePost;
  let xfBuf, partBuf, bglF;
  // 瓦（tiles.js）：每片一个实例，实例数据放在一个存储缓冲里
  let tileBuf, bglT, bgT, pipeTileZ, pipeTile, pipeTileS, burnTex;
  // 掉下来的砖（bricks.js）：每块砖一个实例，同样放在一个存储缓冲里
  let brkBuf, bgB, pipeBrick, pipeBrickS;
  let covTex, covW = 1, covH = 1, covVer = -1; // 盖瓦图
  const TILE_VERTS = 6 * (2 * 10 * 3 + 2 * 10 + 2 * 3); // 和着色器里的 TNA = 10、TNB = 3 对应
  const stage0 = new Uint8ClampedArray(W.N * 4);
  const stage1 = new Uint8ClampedArray(W.N * 4);
  const stage4 = new Uint8Array(W.N * 4);

  async function mkShader(code, label) {
    const m = device.createShaderModule({ code, label });
    const info = await m.getCompilationInfo();
    for (const msg of info.messages) {
      const line = `[WGSL ${label}] ${msg.type} L${msg.lineNum}:${msg.linePos} ${msg.message}`;
      if (msg.type === 'error') { console.error(line); G.error = line; } else console.warn(line);
    }
    return m;
  }

  G.init = async function (cv) {
    canvas = cv;
    if (!navigator.gpu) throw new Error('this browser does not support WebGPU');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter available');
    device = await adapter.requestDevice();
    G.device = device;
    device.addEventListener('uncapturederror', (e) => {
      console.error('[GPU]', e.error.message);
      G.error = e.error.message;
    });
    ctx = canvas.getContext('webgpu');
    format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });

    const TU = GPUTextureUsage;
    vol0 = device.createTexture({ size: [NX, NY, NZ], dimension: '3d', format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    vol1 = device.createTexture({ size: [NX, NY, NZ], dimension: '3d', format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    // 开局墙面的快照：r 密度 g 深度（卡通画风用）
    vol2 = device.createTexture({ size: [NX, NY, NZ], dimension: '3d', format: 'rg8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    // 结构裂缝：rgb = 法线沿 x / y / z 的断面（受力求解那边填，见 statics.js）
    vol3 = device.createTexture({ size: [NX, NY, NZ], dimension: '3d', format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    // 材料：r 砖 g 瓦（这一格是不是，255 / 0） b 风化 a 灰缝掉了多少（255 = 落地的散砖，不画缝）
    vol4 = device.createTexture({ size: [NX, NY, NZ], dimension: '3d', format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    postBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    coarseTex = device.createTexture({ size: [W.CNX, W.CNY, W.CNZ], dimension: '3d', format: 'r8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' });
    postSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    ubuf = device.createBuffer({ size: udata.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // 坠落墙块的阴影图：从太阳方向看过去的深度
    shadowTex = device.createTexture({ size: [SMAP, SMAP], format: 'depth32float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    shadowView = shadowTex.createView();
    shadowSampler = device.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
    sbuf = device.createBuffer({ size: sdata.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

    const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    bgl0 = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    // 盖瓦图（tiles.js 的 cover：屋面平面上每 0.5 格盖没盖着瓦），着色器里挡太阳、挡天光用（见 roofOpen）。没有屋面的场景给 1×1
    {
      const CV = A.tiles.cover;
      covW = Math.max(1, CV.nx); covH = Math.max(1, CV.nz);
      covTex = device.createTexture({ size: [covW, covH], format: 'r8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
      covVer = -1;
    }
    bg0 = device.createBindGroup({
      layout: bgl0,
      entries: [
        { binding: 0, resource: { buffer: ubuf } },
        { binding: 1, resource: sampler },
        { binding: 2, resource: vol0.createView() },
        { binding: 3, resource: vol1.createView() },
        { binding: 4, resource: coarseTex.createView() },
        { binding: 5, resource: vol2.createView() },
        { binding: 6, resource: shadowView },
        { binding: 7, resource: shadowSampler },
        { binding: 8, resource: vol3.createView() },
        { binding: 9, resource: vol4.createView() },
        { binding: 10, resource: covTex.createView() },
      ],
    });
    // 画阴影图的那一遍不能再绑上面这组（阴影图自己在里面），单给它一组
    bglS = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VF, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
    bgS = device.createBindGroup({ layout: bglS, entries: [{ binding: 0, resource: { buffer: sbuf } }, { binding: 1, resource: sampler }] });

    const D = A.debris, P = A.particles;
    xfBuf = device.createBuffer({ size: D.MAXF * D.XFS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    partBuf = device.createBuffer({ size: P.MAXP * 48, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    bgl1 = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: VF, buffer: { type: 'read-only-storage' } }],
    });
    bg1 = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: xfBuf } }] });
    const Ti = A.tiles;
    tileBuf = device.createBuffer({ size: Ti.MAX * Ti.GPU_STRIDE * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    // binding 1：瓦上火烧的痕迹（tilemarks.js，每片 9 × 9 一块的 rg8 贴图）。砖团用同一个布局，绑同一张（它的着色器不读）
    bglT = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: VF, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    const MKs = Ti.marks;
    burnTex = device.createTexture({ size: [MKs.TW, MKs.TH], format: 'rg8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    MKs.full = true;
    const burnView = burnTex.createView();
    bgT = device.createBindGroup({ layout: bglT, entries: [{ binding: 0, resource: { buffer: tileBuf } }, { binding: 1, resource: burnView }] });
    const BK = A.bricks;
    brkBuf = device.createBuffer({ size: BK.MAXI * BK.ISTR * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    bgB = device.createBindGroup({ layout: bglT, entries: [{ binding: 0, resource: { buffer: brkBuf } }, { binding: 1, resource: burnView }] });
    // 每个坠落体一张自己的体积贴图
    bglF = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '3d' } },
      ],
    });

    // 裂缝沿受力求解的小块边界画：把那套网格的原点和块长告诉着色器
    const cb = A.statics.crackBox;
    const common = SH.common + `
const CRK0 = vec3f(${cb.x0}.0, ${cb.y0}.0, ${cb.z0}.0);
const CRKB = ${cb.B}.0;
` + A.tiles.coverWGSL() + W.brickWGSL() + W.tileWGSL() + SH.matCommon;
    const mMarch = await mkShader(common + SH.toon + SH.march, 'march');
    const mFrag = await mkShader(common + SH.toon + SH.cube + SH.frag, 'frag');
    const mPart = await mkShader(common + SH.toon + SH.particle, 'particle');
    const mPost = await mkShader(SH.post, 'post');
    const mShadow = await mkShader(SH.cube + SH.fragShadow, 'shadow');
    const mTile = await mkShader(common + SH.toon + SH.tileMesh + SH.toonTile + SH.tile, 'tile');
    const mTileS = await mkShader(SH.tileMesh + SH.tileShadow, 'tileShadow');
    const mBrick = await mkShader(common + SH.toon + SH.cube + SH.brickInst + SH.brickPass, 'brick');
    const mBrickS = await mkShader(SH.cube + SH.brickInst + SH.brickShadow, 'brickShadow');
    // 第二张目标存"沿视线的距离"，后处理靠它给轮廓描边
    const HDR = 'rgba16float', DEPTH = 'depth32float', DIST = 'r32float';

    pipeMarch = device.createRenderPipeline({
      label: 'march',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }),
      vertex: { module: mMarch, entryPoint: 'vs' },
      fragment: { module: mMarch, entryPoint: 'fs', targets: [{ format: HDR }, { format: DIST }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'always' },
    });
    pipeFrag = device.createRenderPipeline({
      label: 'frag',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglF] }),
      vertex: { module: mFrag, entryPoint: 'vs' },
      fragment: { module: mFrag, entryPoint: 'fs', targets: [{ format: HDR }, { format: DIST }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    pipeShadow = device.createRenderPipeline({
      label: 'shadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglS, bgl1, bglF] }),
      vertex: { module: mShadow, entryPoint: 'vs' },
      fragment: { module: mShadow, entryPoint: 'fs', targets: [] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    // 瓦：先只写深度（颜色目标不写），再按"深度相等"着色 —— 瓦叠了两三层，这样每个像素只着一次色。
    // 不剔背面：瓦的两面、四条边都是真的面（屋里往上看、缺瓦的地方都看得见瓦底）
    const tileLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglT] });
    pipeTileZ = device.createRenderPipeline({
      label: 'tileZ',
      layout: tileLayout,
      vertex: { module: mTile, entryPoint: 'vs' },
      fragment: { module: mTile, entryPoint: 'fsZ', targets: [{ format: HDR, writeMask: 0 }, { format: DIST, writeMask: 0 }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    pipeTile = device.createRenderPipeline({
      label: 'tile',
      layout: tileLayout,
      vertex: { module: mTile, entryPoint: 'vs' },
      fragment: { module: mTile, entryPoint: 'fs', targets: [{ format: HDR }, { format: DIST }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'equal' },
    });
    pipeTileS = device.createRenderPipeline({
      label: 'tileShadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglS, bglT] }),
      vertex: { module: mTileS, entryPoint: 'vs' },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    // 砖：实心的盒子，直接按深度画（不剔背面，盒子的绕向不管）
    pipeBrick = device.createRenderPipeline({
      label: 'brick',
      layout: tileLayout,
      vertex: { module: mBrick, entryPoint: 'vs' },
      fragment: { module: mBrick, entryPoint: 'fs', targets: [{ format: HDR }, { format: DIST }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    pipeBrickS = device.createRenderPipeline({
      label: 'brickShadow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglS, bglT] }),
      vertex: { module: mBrickS, entryPoint: 'vs' },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: 'less' },
    });
    const premul = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' };
    pipePart = device.createRenderPipeline({
      label: 'particle',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }),
      vertex: {
        module: mPart, entryPoint: 'vs',
        buffers: [{
          arrayStride: 48, stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
            { shaderLocation: 2, offset: 32, format: 'float32x4' },
          ],
        }],
      },
      fragment: { module: mPart, entryPoint: 'fs', targets: [{ format: HDR, blend: { color: premul, alpha: premul } }, { format: DIST, writeMask: 0 }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: DEPTH, depthWriteEnabled: false, depthCompare: 'less' },
    });
    bglPost = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    pipePost = device.createRenderPipeline({
      label: 'post',
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglPost] }),
      vertex: { module: mPost, entryPoint: 'vs' },
      fragment: { module: mPost, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    G.ready = true;
  };

  function ensureTargets() {
    const w = Math.max(canvas.width, 8), h = Math.max(canvas.height, 8);
    if (hdrTex && hdrTex.width === w && hdrTex.height === h) return;
    if (hdrTex) { hdrTex.destroy(); depthTex.destroy(); distTex.destroy(); }
    const TU = GPUTextureUsage;
    hdrTex = device.createTexture({ size: [w, h], format: 'rgba16float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    depthTex = device.createTexture({ size: [w, h], format: 'depth32float', usage: TU.RENDER_ATTACHMENT });
    distTex = device.createTexture({ size: [w, h], format: 'r32float', usage: TU.RENDER_ATTACHMENT | TU.TEXTURE_BINDING });
    hdrView = hdrTex.createView();
    depthView = depthTex.createView();
    distView = distTex.createView();
    bgPost = device.createBindGroup({
      layout: bglPost,
      entries: [
        { binding: 0, resource: hdrView }, { binding: 1, resource: postSampler },
        { binding: 2, resource: distView }, { binding: 3, resource: { buffer: postBuf } },
      ],
    });
  }

  function uploadVolumes() {
    const den = W.den, wet = W.wet, burn = W.burn, loose = W.loose, temp = W.temp, timber = W.timber, fresh = W.fresh, soot = W.soot, wetShow = W.wetShow;
    let d = W.dirty;
    if (d.x1 >= d.x0) {
      const w = d.x1 - d.x0 + 1, h = d.y1 - d.y0 + 1, dp = d.z1 - d.z0 + 1;
      let o = 0;
      for (let z = d.z0; z <= d.z1; z++)
        for (let y = d.y0; y <= d.y1; y++) {
          let i = d.x0 + NX * (y + NY * z);
          for (let x = 0; x < w; x++, i++, o += 4) {
            stage0[o] = den[i] * 255;
            const wv = wet[i] * 255, ws = wetShow[i];
            stage0[o + 1] = wv < ws ? wv : ws; // 画面上的湿慢半拍（见 world.js 的 wetShow）
            stage0[o + 2] = burn[i] * 255;
            stage0[o + 3] = loose[i];
          }
        }
      device.queue.writeTexture({ texture: vol0, origin: [d.x0, d.y0, d.z0] }, stage0.subarray(0, o), { bytesPerRow: w * 4, rowsPerImage: h }, [w, h, dp]);
      W.updateCoarse(d);
      W.resetBox(d);
    }
    d = W.dirtyT;
    if (d.x1 >= d.x0) {
      const w = d.x1 - d.x0 + 1, h = d.y1 - d.y0 + 1, dp = d.z1 - d.z0 + 1;
      let o = 0;
      for (let z = d.z0; z <= d.z1; z++)
        for (let y = d.y0; y <= d.y1; y++) {
          let i = d.x0 + NX * (y + NY * z);
          for (let x = 0; x < w; x++, i++, o += 4) {
            stage1[o] = temp[i] * 255;
            stage1[o + 1] = timber[i];
            stage1[o + 2] = fresh[i];
            stage1[o + 3] = soot[i];
          }
        }
      device.queue.writeTexture({ texture: vol1, origin: [d.x0, d.y0, d.z0] }, stage1.subarray(0, o), { bytesPerRow: w * 4, rowsPerImage: h }, [w, h, dp]);
      // 材料和灰缝跟着同一个范围传
      const mat = W.mat, age = W.age, mort = W.mort;
      o = 0;
      for (let z = d.z0; z <= d.z1; z++)
        for (let y = d.y0; y <= d.y1; y++) {
          let i = d.x0 + NX * (y + NY * z);
          for (let x = 0; x < w; x++, i++, o += 4) {
            const m = mat[i];
            stage4[o] = m === 1 ? 255 : 0;
            stage4[o + 1] = m === 2 ? 255 : 0;
            stage4[o + 2] = timber[i] ? age[i] : 0; // 风化只算木头上的（散成土、被清掉木头标记的格子上剩下的不算）
            stage4[o + 3] = mort[i];
          }
        }
      device.queue.writeTexture({ texture: vol4, origin: [d.x0, d.y0, d.z0] }, stage4.subarray(0, o), { bytesPerRow: w * 4, rowsPerImage: h }, [w, h, dp]);
      W.resetBox(d);
    }
    const St = A.statics;
    if (St.crackDirty) {
      // 裂缝在长的时候每帧都要传：只传变了的那一块
      const c = St.crackBox, r = St.crackRect;
      if (r.x1 >= r.x0) {
        device.queue.writeTexture({ texture: vol3, origin: [c.x0 + r.x0, c.y0 + r.y0, c.z0 + r.z0] }, St.crackVol,
          { offset: (r.x0 + c.w * (r.y0 + c.h * r.z0)) * 4, bytesPerRow: c.w * 4, rowsPerImage: c.h }, [r.x1 - r.x0 + 1, r.y1 - r.y0 + 1, r.z1 - r.z0 + 1]);
      }
      St.crackRectReset();
      St.crackDirty = false;
    }
    if (W.restDirty) {
      device.queue.writeTexture({ texture: vol2 }, W.rest, { bytesPerRow: NX * 2, rowsPerImage: NY }, [NX, NY, NZ]);
      W.restDirty = false;
    }
    if (W.coarseDirty) {
      device.queue.writeTexture({ texture: coarseTex }, W.coarse, { bytesPerRow: W.CNX, rowsPerImage: W.CNY }, [W.CNX, W.CNY, W.CNZ]);
      W.coarseDirty = false;
    }
  }

  G.render = function (cam, env) {
    if (!G.ready) return;
    ensureTargets();
    uploadVolumes();

    const th = Math.tan(cam.fov / 2);
    udata[0] = cam.eye[0]; udata[1] = cam.eye[1]; udata[2] = cam.eye[2]; udata[3] = env.time;
    for (let k = 0; k < 3; k++) {
      udata[4 + k] = cam.right[k] * th * cam.aspect;
      udata[8 + k] = cam.up[k] * th;
      udata[12 + k] = cam.fwd[k];
    }
    udata.set(cam.viewProj, 16);
    udata.set(env.sunDir, 32);
    udata.set(env.sunCol, 36);
    udata[40] = NX; udata[41] = NY; udata[42] = NZ; udata[43] = W.GY;
    udata.set(env.brush, 44);
    udata.set(env.brushCol, 48);
    udata.set(env.fireA, 52);
    udata.set(env.fireB, 56);
    udata[60] = canvas.width; udata[61] = canvas.height; udata[62] = env.frame; udata[63] = env.debug || 0;
    udata[64] = C.WX0; udata[65] = C.WX1; udata[66] = W.GY + C.WH; udata[67] = C.ZC;
    udata[68] = C.HALF_BASE; udata[69] = C.HALF_TOP; udata[70] = C.WH; udata[71] = env.style ? 1 : 0;
    udata[72] = C.WIN_X0; udata[73] = C.WIN_X1; udata[74] = C.WIN_Y0; udata[75] = C.WIN_Y1;
    // 太阳方向的正交投影：盖住整面墙和它周围墙块能落到的地方（只有投影的一方需要在里面）
    const D = A.debris, P = A.particles, Ti = A.tiles;
    const tN = Ti.n, BK = A.bricks;
    if (BK.dirty) {
      BK.pack();
      if (BK.nInst) device.queue.writeBuffer(brkBuf, 0, BK.inst.buffer, 0, BK.nInst * BK.ISTR * 4);
    }
    const bN = BK.nInst;
    const shadowOn = D.frags.length > 0 || tN > 0 || bN > 0; // 有坠落块、瓦或者掉下来的砖，才画阴影图
    {
      const l = env.sunDir, R = 175, RZ = 220;
      let rx = l[2], rz = -l[0];
      const rl = 1 / Math.hypot(rx, rz);
      rx *= rl; rz *= rl;
      const vx = l[1] * rz, vy = l[2] * rx - l[0] * rz, vz = -l[1] * rx;
      const cx = NX / 2, cy = W.GY + 30, cz = NZ / 2;
      const iR = 1 / R, iZ = 1 / (2 * RZ), m = sdata;
      m[0] = rx * iR; m[4] = 0; m[8] = rz * iR; m[12] = -(rx * cx + rz * cz) * iR;
      m[1] = vx * iR; m[5] = vy * iR; m[9] = vz * iR; m[13] = -(vx * cx + vy * cy + vz * cz) * iR;
      m[2] = -l[0] * iZ; m[6] = -l[1] * iZ; m[10] = -l[2] * iZ; m[14] = (l[0] * cx + l[1] * cy + l[2] * cz + RZ) * iZ;
      m[3] = 0; m[7] = 0; m[11] = 0; m[15] = 1;
      m[16] = l[0]; m[17] = l[1]; m[18] = l[2]; m[19] = 0;
      udata.set(m.subarray(0, 16), 76);
      udata[92] = shadowOn ? 1 : 0; udata[93] = 1 / SMAP; udata[94] = 0.35 * iZ; udata[95] = 0;
      if (shadowOn) device.queue.writeBuffer(sbuf, 0, sdata);
    }
    device.queue.writeBuffer(ubuf, 0, udata);
    pdata[0] = env.style ? 1 : 0;
    device.queue.writeBuffer(postBuf, 0, pdata);

    for (const g of D.trash) { g.tex.destroy(); if (g.tex2) g.tex2.destroy(); }
    D.trash.length = 0;
    for (const f of D.frags) {
      if (!f.gpu) {
        const tex = device.createTexture({
          size: [f.vw, f.vh, f.vd], dimension: '3d', format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        // 第二张（只在生成时传一次）：r 哪几面是刚掰开的新断面 g 砖 b 瓦 a 灰缝掉了多少
        const tex2 = device.createTexture({
          size: [f.vw, f.vh, f.vd], dimension: '3d', format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        device.queue.writeTexture({ texture: tex2 }, f.vol2, { bytesPerRow: f.vw * 4, rowsPerImage: f.vh }, [f.vw, f.vh, f.vd]);
        f.gpu = {
          tex, tex2,
          bg: device.createBindGroup({ layout: bglF, entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: tex2.createView() }] }),
        };
        f.volDirty = true;
      }
      if (f.volDirty) {
        device.queue.writeTexture({ texture: f.gpu.tex }, f.vol, { bytesPerRow: f.vw * 4, rowsPerImage: f.vh }, [f.vw, f.vh, f.vd]);
        f.volDirty = false;
      }
    }
    if (D.frags.length) device.queue.writeBuffer(xfBuf, 0, D.xf);
    // 瓦：只重传改过的那一段（tiles.js 的 touch）
    if (tN > 0 && Ti.dirtyHi >= Ti.dirtyLo) {
      const lo = Math.max(0, Ti.dirtyLo), hi = Math.min(tN - 1, Ti.dirtyHi);
      if (hi >= lo) {
        Ti.pack(lo, hi);
        const S = Ti.GPU_STRIDE;
        device.queue.writeBuffer(tileBuf, lo * S * 4, Ti.gpu.buffer, lo * S * 4, (hi - lo + 1) * S * 4);
      }
      Ti.dirtyLo = 0; Ti.dirtyHi = -1;
    }
    // 瓦上火烧的痕迹：改过的那几片所在的整行重传（一行 PER 片）；重置时整张重传
    {
      const MK = Ti.marks, rowB = MK.TW * 2 * MK.NB;
      let r0 = -1, r1 = -1;
      if (MK.full) { r0 = 0; r1 = MK.TH / MK.NB - 1; }
      else if (MK.hi >= MK.lo) { r0 = Math.floor(MK.lo / MK.PER); r1 = Math.floor(MK.hi / MK.PER); }
      if (r0 >= 0) device.queue.writeTexture({ texture: burnTex, origin: [0, r0 * MK.NB] }, MK.img, { offset: r0 * rowB, bytesPerRow: MK.TW * 2 }, [MK.TW, (r1 - r0 + 1) * MK.NB]);
      MK.full = false; MK.lo = 0; MK.hi = -1;
    }
    // 盖瓦图（哪里头顶上盖着瓦）：变了才重传
    const CVr = Ti.cover;
    if (CVr.img && CVr.ver !== covVer && CVr.nx === covW && CVr.nz === covH) {
      device.queue.writeTexture({ texture: covTex }, CVr.img, { bytesPerRow: covW }, [covW, covH]);
      covVer = CVr.ver;
    }
    const np = P.fill();
    if (np > 0) device.queue.writeBuffer(partBuf, 0, P.buf.buffer, 0, np * 48);

    const enc = device.createCommandEncoder();
    if (shadowOn) {
      const sp = enc.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: shadowView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      });
      sp.setPipeline(pipeShadow);
      sp.setBindGroup(0, bgS);
      sp.setBindGroup(1, bg1);
      for (const f of D.frags) {
        sp.setBindGroup(2, f.gpu.bg);
        sp.draw(36, 1, 0, f.slot);
      }
      if (tN > 0) {
        sp.setPipeline(pipeTileS);
        sp.setBindGroup(0, bgS);
        sp.setBindGroup(1, bgT);
        sp.draw(TILE_VERTS, tN);
      }
      if (bN > 0) {
        sp.setPipeline(pipeBrickS);
        sp.setBindGroup(0, bgS);
        sp.setBindGroup(1, bgB);
        sp.draw(36, bN);
      }
      sp.end();
    }
    const pass = enc.beginRenderPass({
      colorAttachments: [
        { view: hdrView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        { view: distView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 2e4, g: 0, b: 0, a: 0 } },
      ],
      depthStencilAttachment: { view: depthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
    });
    pass.setBindGroup(0, bg0);
    pass.setPipeline(pipeMarch);
    pass.draw(3);
    if (D.frags.length) {
      pass.setPipeline(pipeFrag);
      pass.setBindGroup(1, bg1);
      for (const f of D.frags) {
        pass.setBindGroup(2, f.gpu.bg);
        pass.draw(36, 1, 0, f.slot);
      }
    }
    if (bN > 0) {
      pass.setBindGroup(1, bgB);
      pass.setPipeline(pipeBrick);
      pass.draw(36, bN);
    }
    if (tN > 0) {
      pass.setBindGroup(1, bgT);
      pass.setPipeline(pipeTileZ);
      pass.draw(TILE_VERTS, tN);
      pass.setPipeline(pipeTile);
      pass.draw(TILE_VERTS, tN);
    }
    if (np > 0) {
      pass.setPipeline(pipePart);
      pass.setVertexBuffer(0, partBuf);
      pass.draw(6, np);
    }
    pass.end();
    const p2 = enc.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
    });
    p2.setPipeline(pipePost);
    p2.setBindGroup(0, bgPost);
    p2.draw(3);
    p2.end();
    device.queue.submit([enc.finish()]);
  };
})(window.A);
