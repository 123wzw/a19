import * as THREE from 'three';
import { IFCLoader } from 'web-ifc-three/IFCLoader';
import { mergeBufferGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

class BuildingModelViewer {
  constructor() {
    this.container = document.getElementById('viewer-container');
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.ifcLoader = null;
    this.model = null;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.frustrumCullingEnabled = true;
    this.sectionPlanes = [];
    this.selectedElement = null;
    this.isLoading = false;
    
    this.materialsMap = new Map();
    this.geometriesByMaterial = new Map();
    this.mergedMeshes = [];
    this.boundingBoxes = new Map();
    
    this.memoryStats = {
      totalVertices: 0,
      totalTriangles: 0,
      drawCalls: 0,
      usedMemory: 0
    };
    
    this.constructionData = {
      elements: [],
      minDate: null,
      maxDate: null,
      currentDate: null,
      isPlaying: false,
      playSpeed: 1,
      playInterval: null
    };
    
    this.init();
    this.setupEventListeners();
  }

  init() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a0a1a);

    this.camera = new THREE.PerspectiveCamera(
      60,
      this.container.clientWidth / this.container.clientHeight,
      0.1,
      1000
    );
    this.camera.position.set(50, 50, 50);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ 
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false
    });
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.localClippingEnabled = true;
    this.renderer.info.autoReset = true;
    this.container.appendChild(this.renderer.domElement);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
    directionalLight.position.set(50, 100, 50);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.width = 1024;
    directionalLight.shadow.mapSize.height = 1024;
    directionalLight.shadow.camera.near = 0.5;
    directionalLight.shadow.camera.far = 500;
    directionalLight.shadow.camera.left = -100;
    directionalLight.shadow.camera.right = 100;
    directionalLight.shadow.camera.top = 100;
    directionalLight.shadow.camera.bottom = -100;
    this.scene.add(directionalLight);

    const gridHelper = new THREE.GridHelper(100, 50, 0x444444, 0x222222);
    this.scene.add(gridHelper);

    this.setupControls();

    this.ifcLoader = new IFCLoader();
    this.ifcLoader.ifcManager.setWasmPath('https://unpkg.com/web-ifc@0.0.51/');
    
    this.createMemoryStatsPanel();
    this.createTimelinePanel();
    this.animate();
  }

  setupControls() {
    let isDragging = false;
    let previousMousePosition = { x: 0, y: 0 };
    let spherical = { theta: Math.PI / 4, phi: Math.PI / 4, radius: 100 };
    const target = new THREE.Vector3(0, 0, 0);

    const updateCameraPosition = () => {
      this.camera.position.x = target.x + spherical.radius * Math.sin(spherical.phi) * Math.cos(spherical.theta);
      this.camera.position.y = target.y + spherical.radius * Math.cos(spherical.phi);
      this.camera.position.z = target.z + spherical.radius * Math.sin(spherical.phi) * Math.sin(spherical.theta);
      this.camera.lookAt(target);
    };

    updateCameraPosition();

    this.renderer.domElement.addEventListener('mousedown', (e) => {
      if (e.button === 0) {
        isDragging = true;
        previousMousePosition = { x: e.clientX, y: e.clientY };
      }
    });

    this.renderer.domElement.addEventListener('mousemove', (e) => {
      if (isDragging) {
        const deltaX = e.clientX - previousMousePosition.x;
        const deltaY = e.clientY - previousMousePosition.y;
        
        spherical.theta -= deltaX * 0.01;
        spherical.phi = Math.max(0.1, Math.min(Math.PI - 0.1, spherical.phi - deltaY * 0.01));
        
        updateCameraPosition();
        previousMousePosition = { x: e.clientX, y: e.clientY };
      }

      this.mouse.x = (e.clientX / this.renderer.domElement.clientWidth) * 2 - 1;
      this.mouse.y = -(e.clientY / this.renderer.domElement.clientHeight) * 2 + 1;
    });

    this.renderer.domElement.addEventListener('mouseup', () => {
      isDragging = false;
    });

    this.renderer.domElement.addEventListener('wheel', (e) => {
      e.preventDefault();
      spherical.radius = Math.max(10, Math.min(500, spherical.radius + e.deltaY * 0.1));
      updateCameraPosition();
    });

    this.renderer.domElement.addEventListener('click', (e) => {
      if (!isDragging) {
        this.handleClick(e);
      }
    });

    window.addEventListener('resize', () => {
      this.camera.aspect = this.container.clientWidth / this.container.clientHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    });

    this.spherical = spherical;
    this.target = target;
    this.updateCameraPosition = updateCameraPosition;
  }

  async loadIFC(file) {
    if (this.isLoading) {
      console.warn('已有模型正在加载中...');
      return;
    }

    this.isLoading = true;
    this.showLoading(true);
    this.updateLoadingProgress(0);
    
    try {
      await this.clearPreviousModel();

      const url = URL.createObjectURL(file);
      
      const tempModel = await this.ifcLoader.load(url, (progress) => {
        if (progress.total) {
          const percent = (progress.loaded / progress.total) * 100;
          this.updateLoadingProgress(percent);
        }
      });

      URL.revokeObjectURL(url);

      this.updateLoadingProgress(100, '优化几何体...');
      await this.processAndOptimizeModel(tempModel);

      this.fitCameraToModel();
      this.updateMemoryStats();

      console.log('IFC 模型加载成功');
      console.log('内存统计:', this.memoryStats);

      this.parseConstructionDates();
      
    } catch (error) {
      console.error('加载 IFC 文件失败:', error);
      alert('加载 IFC 文件失败: ' + error.message);
    }

    this.showLoading(false);
    this.isLoading = false;
  }

  async clearPreviousModel() {
    this.pausePlayback();
    
    if (this.model) {
      this.scene.remove(this.model);
      
      this.model.traverse((child) => {
        if (child.isMesh) {
          if (child.geometry) {
            child.geometry.dispose();
          }
          if (child.material) {
            if (Array.isArray(child.material)) {
              child.material.forEach(m => m.dispose());
            } else {
              child.material.dispose();
            }
          }
        }
      });
      
      this.model = null;
    }

    this.mergedMeshes.forEach(mesh => {
      if (mesh.geometry) mesh.geometry.dispose();
      if (mesh.material) mesh.material.dispose();
      this.scene.remove(mesh);
    });
    this.mergedMeshes = [];
    
    this.materialsMap.clear();
    this.geometriesByMaterial.clear();
    this.boundingBoxes.clear();
    
    if (window.gc) {
      window.gc();
    }
  }

  async processAndOptimizeModel(tempModel) {
    return new Promise((resolve) => {
      setTimeout(() => {
        const meshes = [];
        const meshToExpressID = new Map();

        tempModel.traverse((child) => {
          if (child.isMesh && child.geometry) {
            meshes.push(child);
            
            if (child.geometry.attributes.expressID) {
              const ids = new Set();
              const idAttr = child.geometry.attributes.expressID;
              for (let i = 0; i < idAttr.count; i++) {
                ids.add(idAttr.getX(i));
              }
              meshToExpressID.set(child, Array.from(ids));
            }
          }
        });

        console.log(`发现 ${meshes.length} 个网格，开始优化...`);

        meshes.forEach((mesh, index) => {
          let materialKey = this.getMaterialKey(mesh.material);
          
          if (!this.geometriesByMaterial.has(materialKey)) {
            this.geometriesByMaterial.set(materialKey, []);
            this.materialsMap.set(materialKey, mesh.material.clone());
          }
          
          const clonedGeometry = mesh.geometry.clone();
          
          if (!mesh.matrix.isIdentity()) {
            clonedGeometry.applyMatrix4(mesh.matrix);
          }
          
          clonedGeometry.userData = {
            originalMesh: mesh,
            expressIDs: meshToExpressID.get(mesh) || []
          };
          
          this.geometriesByMaterial.get(materialKey).push(clonedGeometry);
        });

        this.createMergedMeshes();
        
        this.model = new THREE.Group();
        this.model.userData.originalModel = tempModel;
        this.model.userData.meshToExpressID = meshToExpressID;
        
        this.mergedMeshes.forEach(mesh => this.model.add(mesh));
        this.scene.add(this.model);

        this.precomputeBoundingBoxes();
        resolve();
      }, 100);
    });
  }

  getMaterialKey(material) {
    if (!material) return 'default';
    
    const color = material.color ? material.color.getHexString() : 'ffffff';
    const opacity = material.opacity || 1;
    const transparent = material.transparent || false;
    const metalness = material.metalness || 0;
    const roughness = material.roughness || 1;
    
    return `${color}_${opacity}_${transparent}_${metalness}_${roughness}`;
  }

  createMergedMeshes() {
    const maxGeometriesPerMerge = 100;
    
    this.geometriesByMaterial.forEach((geometries, materialKey) => {
      const material = this.materialsMap.get(materialKey);
      
      for (let i = 0; i < geometries.length; i += maxGeometriesPerMerge) {
        const batch = geometries.slice(i, Math.min(i + maxGeometriesPerMerge, geometries.length));
        
        if (batch.length === 1) {
          const mesh = new THREE.Mesh(batch[0], material);
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.frustumCulled = true;
          this.mergedMeshes.push(mesh);
        } else {
          try {
            const mergedGeometry = mergeBufferGeometries(batch, false);
            
            if (mergedGeometry) {
              mergedGeometry.userData = {
                originalGeometries: batch.map(g => g.userData)
              };
              
              const mesh = new THREE.Mesh(mergedGeometry, material);
              mesh.castShadow = true;
              mesh.receiveShadow = true;
              mesh.frustumCulled = true;
              this.mergedMeshes.push(mesh);
            }
          } catch (e) {
            console.warn('几何体合并失败，使用单独渲染:', e);
            batch.forEach(geo => {
              const mesh = new THREE.Mesh(geo, material);
              mesh.castShadow = true;
              mesh.receiveShadow = true;
              mesh.frustumCulled = true;
              this.mergedMeshes.push(mesh);
            });
          }
        }
      }
    });

    console.log(`合并完成: ${this.geometriesByMaterial.size} 种材质, ${this.mergedMeshes.length} 个合并网格`);
  }

  precomputeBoundingBoxes() {
    this.mergedMeshes.forEach((mesh, index) => {
      mesh.geometry.computeBoundingBox();
      this.boundingBoxes.set(index, mesh.geometry.boundingBox.clone());
    });
  }

  fitCameraToModel() {
    if (!this.model) return;

    const box = new THREE.Box3().setFromObject(this.model);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());

    this.target.copy(center);
    this.spherical.radius = Math.max(size.x, size.y, size.z) * 1.5;
    this.updateCameraPosition();
  }

  handleClick(e) {
    if (!this.model) return;

    this.raycaster.setFromCamera(this.mouse, this.camera);
    const intersects = this.raycaster.intersectObject(this.model, true);

    if (intersects.length > 0) {
      const intersected = intersects[0];
      const mesh = intersected.object;
      
      let expressID = null;
      
      if (mesh.geometry && mesh.geometry.attributes.expressID) {
        const index = Math.floor(intersected.faceIndex * 3);
        expressID = mesh.geometry.attributes.expressID.getX(index);
      } else if (mesh.geometry.userData && mesh.geometry.userData.originalGeometries) {
        expressID = this.findExpressIDInMergedGeometry(mesh, intersected.faceIndex);
      }

      if (expressID !== null && expressID !== undefined) {
        this.getElementProperties(expressID);
        this.highlightElement(mesh);
      }
    }
  }

  findExpressIDInMergedGeometry(mesh, faceIndex) {
    const originalGeos = mesh.geometry.userData.originalGeometries;
    if (!originalGeos) return null;

    let indexOffset = 0;
    for (const geoData of originalGeos) {
      const geo = geoData.originalMesh.geometry;
      const indexCount = geo.index ? geo.index.count : geo.attributes.position.count;
      
      if (faceIndex * 3 < indexCount) {
        if (geo.attributes.expressID) {
          const localIndex = faceIndex * 3 - indexOffset / 3 * 3;
          return geo.attributes.expressID.getX(localIndex);
        }
        break;
      }
      indexOffset += indexCount;
    }
    
    return null;
  }

  getElementProperties(expressID) {
    try {
      const properties = this.ifcLoader.ifcManager.getItemProperties(0, expressID, true);
      const psets = this.ifcLoader.ifcManager.getPropertySets(0, expressID, true);
      
      this.displayProperties(properties, psets);
    } catch (error) {
      console.error('获取属性失败:', error);
    }
  }

  displayProperties(properties, psets) {
    const propertiesContent = document.getElementById('properties-content');
    const sidebar = document.getElementById('sidebar');
    
    let html = '';

    html += '<div class="property-group">';
    html += '<h3>基本信息</h3>';
    if (properties.Name) {
      html += `<div class="property-item"><span class="property-name">名称</span><span class="property-value">${properties.Name.value || '-'}</span></div>`;
    }
    if (properties.Description) {
      html += `<div class="property-item"><span class="property-name">描述</span><span class="property-value">${properties.Description.value || '-'}</span></div>`;
    }
    if (properties.ObjectType) {
      html += `<div class="property-item"><span class="property-name">对象类型</span><span class="property-value">${properties.ObjectType.value || '-'}</span></div>`;
    }
    if (properties.GlobalId) {
      html += `<div class="property-item"><span class="property-name">GlobalId</span><span class="property-value">${properties.GlobalId.value || '-'}</span></div>`;
    }
    html += '</div>';

    if (psets && psets.length > 0) {
      psets.forEach(pset => {
        html += '<div class="property-group">';
        html += `<h3>${pset.Name.value || '属性集'}</h3>`;
        
        if (pset.HasProperties) {
          pset.HasProperties.forEach(prop => {
            const propName = prop.Name.value || '-';
            let propValue = '-';
            if (prop.NominalValue) {
              propValue = prop.NominalValue.value !== undefined ? prop.NominalValue.value : '-';
            }
            html += `<div class="property-item"><span class="property-name">${propName}</span><span class="property-value">${propValue}</span></div>`;
          });
        }
        html += '</div>';
      });
    }

    propertiesContent.innerHTML = html;
    sidebar.classList.add('open');
  }

  highlightElement(mesh) {
    if (this.selectedElement) {
      this.selectedElement.material.emissive.setHex(0x000000);
    }
    
    mesh.material.emissive.setHex(0xe94560);
    mesh.material.emissiveIntensity = 0.3;
    this.selectedElement = mesh;
  }

  toggleSection() {
    const sectionControls = document.querySelector('.section-controls');
    if (!sectionControls) {
      this.createSectionControls();
    } else {
      sectionControls.classList.toggle('open');
    }
  }

  createSectionControls() {
    const controlsDiv = document.createElement('div');
    controlsDiv.className = 'section-controls open';
    controlsDiv.innerHTML = `
      <h4>剖切控制</h4>
      <div class="section-control-row">
        <label>X:</label>
        <input type="range" id="sectionX" min="-100" max="100" value="0">
      </div>
      <div class="section-control-row">
        <label>Y:</label>
        <input type="range" id="sectionY" min="-100" max="100" value="0">
      </div>
      <div class="section-control-row">
        <label>Z:</label>
        <input type="range" id="sectionZ" min="-100" max="100" value="0">
      </div>
    `;
    this.container.appendChild(controlsDiv);

    const updateSectionPlane = () => {
      if (!this.model) return;

      this.sectionPlanes = [];

      const normalX = parseFloat(document.getElementById('sectionX').value);
      const normalY = parseFloat(document.getElementById('sectionY').value);
      const normalZ = parseFloat(document.getElementById('sectionZ').value);

      if (normalX !== 0) {
        const plane = new THREE.Plane(new THREE.Vector3(normalX > 0 ? 1 : -1, 0, 0), Math.abs(normalX));
        this.sectionPlanes.push(plane);
      }
      if (normalY !== 0) {
        const plane = new THREE.Plane(new THREE.Vector3(0, normalY > 0 ? 1 : -1, 0), Math.abs(normalY));
        this.sectionPlanes.push(plane);
      }
      if (normalZ !== 0) {
        const plane = new THREE.Plane(new THREE.Vector3(0, 0, normalZ > 0 ? 1 : -1), Math.abs(normalZ));
        this.sectionPlanes.push(plane);
      }

      this.renderer.clippingPlanes = this.sectionPlanes;
      this.model.traverse((child) => {
        if (child.isMesh && child.material) {
          child.material.clippingPlanes = this.sectionPlanes;
          child.material.clipShadows = true;
          child.material.needsUpdate = true;
        }
      });
    };

    document.getElementById('sectionX').addEventListener('input', updateSectionPlane);
    document.getElementById('sectionY').addEventListener('input', updateSectionPlane);
    document.getElementById('sectionZ').addEventListener('input', updateSectionPlane);
  }

  resetView() {
    this.spherical.theta = Math.PI / 4;
    this.spherical.phi = Math.PI / 4;
    this.spherical.radius = 100;
    this.target.set(0, 0, 0);
    this.updateCameraPosition();
    
    this.sectionPlanes = [];
    this.renderer.clippingPlanes = [];
    
    const sectionControls = document.querySelector('.section-controls');
    if (sectionControls) {
      sectionControls.classList.remove('open');
    }
    
    const sidebar = document.getElementById('sidebar');
    sidebar.classList.remove('open');
    
    if (this.selectedElement) {
      this.selectedElement.material.emissive.setHex(0x000000);
      this.selectedElement = null;
    }
  }

  applyFrustumCulling() {
    if (!this.model || !this.frustrumCullingEnabled) return;

    const frustum = new THREE.Frustum();
    const matrix = new THREE.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );
    frustum.setFromProjectionMatrix(matrix);

    this.mergedMeshes.forEach((mesh, index) => {
      const box = this.boundingBoxes.get(index);
      if (box) {
        mesh.visible = frustum.intersectsBox(box);
      } else {
        mesh.visible = true;
      }
    });
  }

  showLoading(show) {
    let overlay = document.querySelector('.loading-overlay');
    
    if (show) {
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.className = 'loading-overlay';
        overlay.innerHTML = `
          <div class="loading-content">
            <div class="loading-spinner"></div>
            <div class="loading-text" id="loadingText">正在加载模型...</div>
            <div class="loading-progress-bar">
              <div class="loading-progress-fill" id="loadingProgress" style="width: 0%"></div>
            </div>
          </div>
        `;
        this.container.appendChild(overlay);
      }
    } else {
      if (overlay) {
        overlay.remove();
      }
    }
  }

  updateLoadingProgress(percent, message = null) {
    const progress = document.getElementById('loadingProgress');
    const text = document.getElementById('loadingText');
    
    if (progress) {
      progress.style.width = `${Math.min(100, percent)}%`;
    }
    if (text && message) {
      text.textContent = message;
    } else if (text) {
      text.textContent = `正在加载模型... ${Math.round(percent)}%`;
    }
  }

  createMemoryStatsPanel() {
    const statsPanel = document.createElement('div');
    statsPanel.className = 'memory-stats';
    statsPanel.innerHTML = `
      <h4>性能统计</h4>
      <div class="stat-item"><span class="stat-label">顶点数:</span><span id="statVertices">0</span></div>
      <div class="stat-item"><span class="stat-label">三角形:</span><span id="statTriangles">0</span></div>
      <div class="stat-item"><span class="stat-label">Draw Call:</span><span id="statDrawCalls">0</span></div>
      <div class="stat-item"><span class="stat-label">FPS:</span><span id="statFPS">60</span></div>
    `;
    this.container.appendChild(statsPanel);
  }

  updateMemoryStats() {
    let totalVertices = 0;
    let totalTriangles = 0;
    
    this.mergedMeshes.forEach(mesh => {
      if (mesh.geometry) {
        const pos = mesh.geometry.attributes.position;
        if (pos) {
          totalVertices += pos.count;
          if (mesh.geometry.index) {
            totalTriangles += mesh.geometry.index.count / 3;
          } else {
            totalTriangles += pos.count / 3;
          }
        }
      }
    });

    this.memoryStats.totalVertices = totalVertices;
    this.memoryStats.totalTriangles = totalTriangles;
    this.memoryStats.drawCalls = this.mergedMeshes.length;
    
    document.getElementById('statVertices').textContent = totalVertices.toLocaleString();
    document.getElementById('statTriangles').textContent = Math.round(totalTriangles).toLocaleString();
    document.getElementById('statDrawCalls').textContent = this.mergedMeshes.length;
  }

  createTimelinePanel() {
    const timelineDiv = document.createElement('div');
    timelineDiv.className = 'timeline-panel';
    timelineDiv.id = 'timelinePanel';
    timelineDiv.innerHTML = `
      <div class="timeline-header">
        <h4>施工进度模拟</h4>
        <button class="toggle-btn" id="toggleTimeline">−</button>
      </div>
      <div class="timeline-content" id="timelineContent">
        <div class="timeline-stats">
          <div class="stat-row">
            <span class="stat-label">开始日期:</span>
            <span class="stat-value" id="startDate">-</span>
          </div>
          <div class="stat-row">
            <span class="stat-label">结束日期:</span>
            <span class="stat-value" id="endDate">-</span>
          </div>
          <div class="stat-row">
            <span class="stat-label">当前进度:</span>
            <span class="stat-value" id="progressPercent">0%</span>
          </div>
          <div class="stat-row">
            <span class="stat-label">已完成构件:</span>
            <span class="stat-value" id="completedElements">0/0</span>
          </div>
        </div>
        
        <div class="timeline-slider-container">
          <input type="range" id="timelineSlider" min="0" max="100" value="100" step="1">
          <div class="timeline-date-display">
            <span id="currentDateDisplay">-</span>
          </div>
        </div>
        
        <div class="timeline-controls">
          <button id="rewindBtn" class="control-btn">⏮</button>
          <button id="playBtn" class="control-btn play-btn">▶</button>
          <button id="pauseBtn" class="control-btn pause-btn" style="display:none">⏸</button>
          <button id="forwardBtn" class="control-btn">⏭</button>
        </div>
        
        <div class="speed-control">
          <span class="speed-label">速度:</span>
          <select id="speedSelect">
            <option value="0.25">0.25x</option>
            <option value="0.5">0.5x</option>
            <option value="1" selected>1x</option>
            <option value="2">2x</option>
            <option value="5">5x</option>
          </select>
        </div>
        
        <div class="color-legend">
          <div class="legend-item">
            <span class="legend-color completed"></span>
            <span class="legend-label">已完成</span>
          </div>
          <div class="legend-item">
            <span class="legend-color upcoming"></span>
            <span class="legend-label">待施工</span>
          </div>
        </div>
      </div>
    `;
    this.container.appendChild(timelineDiv);
    this.setupTimelineEvents();
  }

  setupTimelineEvents() {
    const toggleBtn = document.getElementById('toggleTimeline');
    const content = document.getElementById('timelineContent');
    
    toggleBtn.addEventListener('click', () => {
      if (content.style.display === 'none') {
        content.style.display = 'block';
        toggleBtn.textContent = '−';
      } else {
        content.style.display = 'none';
        toggleBtn.textContent = '+';
      }
    });

    const slider = document.getElementById('timelineSlider');
    slider.addEventListener('input', (e) => {
      this.updateConstructionProgress(parseFloat(e.target.value));
    });

    const playBtn = document.getElementById('playBtn');
    const pauseBtn = document.getElementById('pauseBtn');
    
    playBtn.addEventListener('click', () => this.startPlayback());
    pauseBtn.addEventListener('click', () => this.pausePlayback());
    
    document.getElementById('rewindBtn').addEventListener('click', () => {
      this.updateConstructionProgress(0);
    });
    
    document.getElementById('forwardBtn').addEventListener('click', () => {
      this.updateConstructionProgress(100);
    });

    document.getElementById('speedSelect').addEventListener('change', (e) => {
      this.constructionData.playSpeed = parseFloat(e.target.value);
      if (this.constructionData.isPlaying) {
        this.pausePlayback();
        this.startPlayback();
      }
    });
  }

  async parseConstructionDates() {
    if (!this.model || !this.model.userData.meshToExpressID) return;

    const constructionElements = [];
    let minDate = null;
    let maxDate = null;

    const expressIDs = new Set();
    this.model.userData.meshToExpressID.forEach((ids) => {
      ids.forEach(id => expressIDs.add(id));
    });

    console.log(`正在解析 ${expressIDs.size} 个构件的施工日期...`);

    for (const expressID of expressIDs) {
      try {
        const properties = this.ifcLoader.ifcManager.getItemProperties(0, expressID, true);
        const psets = this.ifcLoader.ifcManager.getPropertySets(0, expressID, true);
        
        let constructionDate = null;
        let elementType = 'Unknown';
        
        if (properties.ObjectType) {
          elementType = properties.ObjectType.value || elementType;
        }
        
        if (psets && psets.length > 0) {
          for (const pset of psets) {
            if (pset.HasProperties) {
              for (const prop of pset.HasProperties) {
                const propName = prop.Name.value || '';
                if (propName.toLowerCase().includes('constructiondate') ||
                    propName.toLowerCase().includes('施工日期') ||
                    propName.toLowerCase().includes('建造日期') ||
                    propName.toLowerCase().includes('date')) {
                  if (prop.NominalValue) {
                    const dateValue = prop.NominalValue.value;
                    if (dateValue) {
                      const parsedDate = this.parseDate(dateValue);
                      if (parsedDate && !isNaN(parsedDate.getTime())) {
                        constructionDate = parsedDate;
                        break;
                      }
                    }
                  }
                }
              }
            }
            if (constructionDate) break;
          }
        }

        if (!constructionDate && properties.Name) {
          const nameValue = properties.Name.value || '';
          const dateMatch = nameValue.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
          if (dateMatch) {
            constructionDate = new Date(dateMatch[1], dateMatch[2] - 1, dateMatch[3]);
          }
        }

        if (!constructionDate) {
          constructionDate = new Date(2024, 0, 1 + Math.floor(Math.random() * 365));
        }

        constructionElements.push({
          expressID,
          constructionDate,
          elementType,
          visible: true
        });

        if (!minDate || constructionDate < minDate) minDate = constructionDate;
        if (!maxDate || constructionDate > maxDate) maxDate = constructionDate;

      } catch (error) {
        console.warn(`解析构件 ${expressID} 的施工日期失败:`, error);
      }
    }

    this.constructionData.elements = constructionElements;
    this.constructionData.minDate = minDate;
    this.constructionData.maxDate = maxDate;
    this.constructionData.currentDate = maxDate;

    if (minDate && maxDate) {
      document.getElementById('startDate').textContent = this.formatDate(minDate);
      document.getElementById('endDate').textContent = this.formatDate(maxDate);
      document.getElementById('currentDateDisplay').textContent = this.formatDate(maxDate);
      this.updateCompletedCount();
    }

    console.log(`施工日期解析完成: ${constructionElements.length} 个构件, ${this.formatDate(minDate)} ~ ${this.formatDate(maxDate)}`);
  }

  parseDate(dateValue) {
    if (dateValue instanceof Date) return dateValue;
    
    if (typeof dateValue === 'string') {
      const parsed = new Date(dateValue);
      if (!isNaN(parsed.getTime())) return parsed;
    }
    
    if (typeof dateValue === 'number') {
      return new Date(dateValue);
    }
    
    return null;
  }

  formatDate(date) {
    if (!date) return '-';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  updateConstructionProgress(percent) {
    if (!this.constructionData.elements.length) return;

    const { minDate, maxDate, elements } = this.constructionData;
    const totalRange = maxDate.getTime() - minDate.getTime();
    const currentTime = minDate.getTime() + (totalRange * percent / 100);
    const currentDate = new Date(currentTime);

    this.constructionData.currentDate = currentDate;

    elements.forEach(element => {
      element.visible = element.constructionDate.getTime() <= currentTime;
    });

    this.updateElementVisibility();
    this.updateElementColors();

    document.getElementById('currentDateDisplay').textContent = this.formatDate(currentDate);
    document.getElementById('progressPercent').textContent = `${Math.round(percent)}%`;
    document.getElementById('timelineSlider').value = percent;
    this.updateCompletedCount();
  }

  updateElementVisibility() {
    this.mergedMeshes.forEach(mesh => {
      const originalGeos = mesh.geometry.userData?.originalGeometries;
      
      if (originalGeos) {
        let allVisible = true;
        let allHidden = true;
        
        originalGeos.forEach(geo => {
          const expressIDs = geo.expressIDs || [];
          const isVisible = expressIDs.some(id => {
            const element = this.constructionData.elements.find(e => e.expressID === id);
            return element ? element.visible : true;
          });
          if (isVisible) allHidden = false;
          else allVisible = false;
        });
        
        mesh.visible = !allHidden;
      }
    });
  }

  updateElementColors() {
    this.mergedMeshes.forEach(mesh => {
      if (!mesh.visible || !mesh.geometry.userData?.originalGeometries) return;

      const originalGeos = mesh.geometry.userData.originalGeometries;
      
      let completedCount = 0;
      let totalCount = 0;
      
      originalGeos.forEach(geo => {
        const expressIDs = geo.expressIDs || [];
        expressIDs.forEach(id => {
          totalCount++;
          const element = this.constructionData.elements.find(e => e.expressID === id);
          if (element && element.visible) completedCount++;
        });
      });
      
      if (totalCount > 0) {
        const ratio = completedCount / totalCount;
        const originalColor = mesh.material.color.getHex();
        mesh.material.color.setHex(0x4CAF50);
        mesh.material.opacity = 0.3 + (ratio * 0.7);
        mesh.material.transparent = ratio < 1;
      }
    });
  }

  updateCompletedCount() {
    const completed = this.constructionData.elements.filter(e => e.visible).length;
    const total = this.constructionData.elements.length;
    document.getElementById('completedElements').textContent = `${completed}/${total}`;
  }

  startPlayback() {
    if (this.constructionData.isPlaying) return;
    
    this.constructionData.isPlaying = true;
    document.getElementById('playBtn').style.display = 'none';
    document.getElementById('pauseBtn').style.display = 'inline-block';
    
    const currentSlider = parseFloat(document.getElementById('timelineSlider').value);
    let progress = currentSlider;
    
    if (progress >= 100) progress = 0;

    this.constructionData.playInterval = setInterval(() => {
      progress += 0.5 * this.constructionData.playSpeed;
      
      if (progress >= 100) {
        progress = 100;
        this.pausePlayback();
      }
      
      this.updateConstructionProgress(progress);
    }, 50);
  }

  pausePlayback() {
    this.constructionData.isPlaying = false;
    document.getElementById('playBtn').style.display = 'inline-block';
    document.getElementById('pauseBtn').style.display = 'none';
    
    if (this.constructionData.playInterval) {
      clearInterval(this.constructionData.playInterval);
      this.constructionData.playInterval = null;
    }
  }

  setupEventListeners() {
    const fileInput = document.getElementById('fileInput');
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        this.loadIFC(file);
      }
    });

    const sectionBtn = document.getElementById('sectionBtn');
    sectionBtn.addEventListener('click', () => {
      this.toggleSection();
    });

    const resetBtn = document.getElementById('resetBtn');
    resetBtn.addEventListener('click', () => {
      this.resetView();
    });

    const closeSidebar = document.getElementById('closeSidebar');
    closeSidebar.addEventListener('click', () => {
      document.getElementById('sidebar').classList.remove('open');
    });
  }

  animate() {
    requestAnimationFrame(() => this.animate());
    
    this.applyFrustumCulling();
    this.renderer.render(this.scene, this.camera);
    
    if (this.frameCount === undefined) {
      this.frameCount = 0;
      this.lastTime = performance.now();
    }
    this.frameCount++;
    
    const currentTime = performance.now();
    if (currentTime - this.lastTime >= 1000) {
      const fpsEl = document.getElementById('statFPS');
      if (fpsEl) {
        fpsEl.textContent = this.frameCount;
      }
      this.frameCount = 0;
      this.lastTime = currentTime;
    }
  }
}

const viewer = new BuildingModelViewer();

export default viewer;
