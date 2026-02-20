import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Mic, Volume2, Camera, Play, Pause, ArrowLeftRight, Settings, StopCircle } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import * as ort from 'onnxruntime-web';
import { Hands, type Results, HAND_CONNECTIONS } from '@mediapipe/hands';
import { Camera as CameraUtils } from '@mediapipe/camera_utils';

// USE LOCAL WASM FILES (Copied by vite-plugin-static-copy)
// This is much more stable than CDN and ensures version match
ort.env.wasm.wasmPaths = '/';
ort.env.wasm.simd = true;

const Translator = () => {
    const { t } = useLanguage();
    const [isCapturing, setIsCapturing] = useState(false);
    const [detectedSign, setDetectedSign] = useState<string>("Ready to begin");
    const [confidence, setConfidence] = useState<number>(0);
    const [transcript, setTranscript] = useState<string[]>([]);
    const [isListening, setIsListening] = useState(false);
    const [mode, setMode] = useState<'isl-to-text' | 'text-to-isl'>('isl-to-text');
    const [modelLoaded, setModelLoaded] = useState(false);
    const [fps, setFps] = useState<number>(0);
    const [latency, setLatency] = useState<number>(0);

    const videoRef = useRef<HTMLVideoElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sessionRef = useRef<ort.InferenceSession | null>(null);
    const handsRef = useRef<Hands | null>(null);
    const cameraRef = useRef<CameraUtils | null>(null);
    const frameCountRef = useRef<number>(0);
    const lastFpsUpdateRef = useRef<number>(Date.now());
    const logThrottleRef = useRef<number>(0);

    // Ensure these match your Python 'dir_' labels exactly - 42 classes 
    // SORTED ALPHABETICALLY as per instructions to match standard Folder datasets
    const ISL_CLASSES = [
        'Bad', 'Brother', 'Drink', 'Eat', 'Family', 'Father', 'Friend', 'Go',
        'Good', 'Good morning', 'Goodbye', 'Happy', 'Have', 'Hello', 'Help',
        'How', 'How are you', 'I', 'Like', 'Love', 'Mother', 'Need', 'No',
        'Play', 'Please', 'Sad', 'Sister', 'Sleep', 'Sorry', 'Study',
        'Thank you', 'They', 'Want', 'We', 'Welcome', 'What', 'When',
        'Where', 'Why', 'Work', 'Yes', 'You'
    ];

    useEffect(() => {
        const loadModel = async () => {
            try {
                // Initialize session
                const session = await ort.InferenceSession.create('/isl_model.onnx', {
                    executionProviders: ['wasm'],
                    graphOptimizationLevel: 'all'
                });

                sessionRef.current = session;
                setModelLoaded(true);
                setDetectedSign("Model loaded - Ready to start");
                console.log('✅ ONNX Model Loaded. Inputs:', session.inputNames);
                console.log('✅ ONNX Model Outputs:', session.outputNames);
            } catch (error) {
                console.error('❌ Model Load Error:', error);
                setDetectedSign("Error loading model - Check WASM paths");
            }
        };

        loadModel();
        return () => { stopSession(); };
    }, []);

    const startSession = async () => {
        if (!videoRef.current || !canvasRef.current || !modelLoaded) return;

        try {
            setIsCapturing(true);

            // Initialize Hands
            const hands = new Hands({
                locateFile: (file) => {
                    return `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`;
                }
            });

            hands.setOptions({
                maxNumHands: 1,
                modelComplexity: 1,
                minDetectionConfidence: 0.5,
                minTrackingConfidence: 0.5
            });

            hands.onResults(onResults);
            handsRef.current = hands;

            // Initialize Camera
            const camera = new CameraUtils(videoRef.current, {
                onFrame: async () => {
                    if (videoRef.current && handsRef.current) {
                        await handsRef.current.send({ image: videoRef.current });
                    }
                },
                width: 640,
                height: 480
            });

            cameraRef.current = camera;
            await camera.start();
            setDetectedSign("Camera started - Show hand");

        } catch (error) {
            console.error("Error starting session:", error);
            setDetectedSign("Error: " + (error instanceof Error ? error.message : String(error)));
            setIsCapturing(false);
        }
    };

    const stopSession = () => {
        setIsCapturing(false);

        if (handsRef.current) {
            handsRef.current.close();
            handsRef.current = null;
        }

        if (cameraRef.current) {
            cameraRef.current.stop();
            cameraRef.current = null;
        }

        // Also stop video tracks explicitly
        if (videoRef.current && videoRef.current.srcObject) {
            const stream = videoRef.current.srcObject as MediaStream;
            stream.getTracks().forEach(track => track.stop());
            videoRef.current.srcObject = null;
        }

        setDetectedSign("Session stopped");
        setConfidence(0);
        setFps(0);
    };

    const drawLandmarks = (ctx: CanvasRenderingContext2D, landmarks: any[]) => {
        // Draw connections
        ctx.strokeStyle = '#00FF00';
        ctx.lineWidth = 2;
        for (const [start, end] of HAND_CONNECTIONS) {
            const p1 = landmarks[start];
            const p2 = landmarks[end];
            ctx.beginPath();
            ctx.moveTo(p1.x * ctx.canvas.width, p1.y * ctx.canvas.height);
            ctx.lineTo(p2.x * ctx.canvas.width, p2.y * ctx.canvas.height);
            ctx.stroke();
        }

        // Draw points
        ctx.fillStyle = '#FF0000';
        for (const landmark of landmarks) {
            ctx.beginPath();
            ctx.arc(landmark.x * ctx.canvas.width, landmark.y * ctx.canvas.height, 4, 0, 2 * Math.PI);
            ctx.fill();
        }
    };

    const processLandmarks = (landmarks: any[]): Float32Array => {
        // Step 1: Extract and Mirror (matches your Python: mirrored_x = 1 - x)
        const mirroredCoords = landmarks.map(lm => ({
            x: 1 - lm.x,
            y: lm.y
        }));

        // Step 2: Relativize (matches your Python: x - min_x)
        const minX = Math.min(...mirroredCoords.map(c => c.x));
        const minY = Math.min(...mirroredCoords.map(c => c.y));

        // Create flattened array [x1, y1, x2, y2, ...] - length 42
        const normalized = new Float32Array(42);
        mirroredCoords.forEach((coord, i) => {
            normalized[i * 2] = coord.x - minX;
            normalized[i * 2 + 1] = coord.y - minY;
        });

        return normalized;
    };

    const runInference = async (inputData: Float32Array) => {
        if (!sessionRef.current) return null;

        try {
            const startTime = performance.now();
            const inputName = sessionRef.current.inputNames[0];

            // Create tensor matching shape [1, 42]
            const tensor = new ort.Tensor('float32', inputData, [1, 42]);
            const feeds = { [inputName]: tensor };

            // Dynamic Output Access - Explicitly check first output
            const outputKey = sessionRef.current.outputNames[0];

            // CRITICAL FIX: Explicitly fetch ONLY 'output_label' (index 0)
            // This prevents the error: "Can't access output tensor data on index 1" (ZipMap issue)
            const results = await sessionRef.current.run(feeds, [outputKey]);

            const outputTensor = results[outputKey];

            // Debug: log raw results (Uncommented as requested)
            if (logThrottleRef.current++ % 50 === 0) {
                console.log('🔍 Raw Inference Results:', results);
                console.log('🔍 Output Key Used:', outputKey);
                console.log('🔍 Output Tensor Type:', outputTensor.type);
            }

            let prediction: string | null = null;
            let conf = 0;

            // Handle output types
            if (outputTensor.type === 'int64' || outputTensor.type === 'int32') {
                // Class Index
                const data = outputTensor.data;
                const classIndex = Number(data[0]);
                prediction = ISL_CLASSES[classIndex];
                conf = 0.95; // High confidence for hard classification
            } else if (outputTensor.type === 'string') {
                // Direct label
                const data = outputTensor.data as string[];
                prediction = data[0];
                conf = 0.95;
            } else if (outputTensor.type === 'float32') {
                // Probabilities
                const data = outputTensor.data as Float32Array;
                let maxIdx = 0;
                let maxVal = -Infinity;
                for (let i = 0; i < data.length; i++) {
                    if (data[i] > maxVal) {
                        maxVal = data[i];
                        maxIdx = i;
                    }
                }
                // Softmax
                const expSum = Array.from(data).reduce((a, b) => a + Math.exp(b), 0);
                const softmaxConf = Math.exp(maxVal) / expSum;

                prediction = ISL_CLASSES[maxIdx];
                conf = softmaxConf;
            }

            setLatency(Math.round(performance.now() - startTime));
            return { prediction: prediction || `Unknown Class`, confidence: conf };

        } catch (error) {
            console.error('Inference error:', error);
            return null;
        }
    };

    const onResults = async (results: Results) => {
        if (!canvasRef.current || !videoRef.current) return;

        const canvasCtx = canvasRef.current.getContext('2d');
        if (!canvasCtx) return;

        // 1. Draw UI
        canvasCtx.save();
        canvasCtx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
        canvasCtx.drawImage(results.image, 0, 0, canvasRef.current.width, canvasRef.current.height);

        // Update FPS
        frameCountRef.current++;
        const now = Date.now();
        if (now - lastFpsUpdateRef.current >= 1000) {
            setFps(frameCountRef.current);
            frameCountRef.current = 0;
            lastFpsUpdateRef.current = now;
        }

        // 2. Process Hand
        if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
            const landmarks = results.multiHandLandmarks[0];
            drawLandmarks(canvasCtx, landmarks);

            const input = processLandmarks(landmarks);
            const result = await runInference(input);

            if (result) {
                setDetectedSign(result.prediction);
                setConfidence(result.confidence);

                // Add to transcript if high confidence
                if (result.confidence > 0.8) {
                    setTranscript(prev => {
                        const last = prev[prev.length - 1];
                        if (last !== result.prediction) {
                            return [...prev, result.prediction];
                        }
                        return prev;
                    });
                }
            }
        } else {
            setDetectedSign("No hand detected");
            setConfidence(0);
        }
        canvasCtx.restore();
    };

    const handleTextToSpeech = () => {
        if (detectedSign) {
            const utterance = new SpeechSynthesisUtterance(detectedSign);
            window.speechSynthesis.speak(utterance);
        }
    };

    return (
        <div className="min-h-screen bg-black text-white p-6">
            <header className="flex justify-between items-center mb-8">
                <div>
                    <h1 className="text-2xl font-bold bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent">
                        SignBridge Translator
                    </h1>
                    <p className="text-gray-400 text-sm">Real-time Indian Sign Language</p>
                </div>
                <div className="flex gap-4">
                    <button
                        className="px-4 py-2 bg-gray-800 rounded-lg flex items-center gap-2 hover:bg-gray-700 transition"
                        onClick={() => setMode(mode === 'isl-to-text' ? 'text-to-isl' : 'isl-to-text')}
                    >
                        <ArrowLeftRight size={18} />
                        {mode === 'isl-to-text' ? 'ISL to Text' : 'Text to ISL'}
                    </button>
                </div>
            </header>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main Camera Feed */}
                <div className="lg:col-span-2 relative aspect-video bg-gray-900 rounded-2xl overflow-hidden shadow-2xl border border-gray-800">
                    <video ref={videoRef} className="hidden" />
                    <canvas ref={canvasRef} className="w-full h-full object-cover transform scale-x-[-1]" width={640} height={480} />

                    {/* Controls Overlay */}
                    <div className="absolute bottom-6 left-1/2 transform -translate-x-1/2 flex gap-4">
                        {!isCapturing ? (
                            <button
                                onClick={startSession}
                                disabled={!modelLoaded}
                                className={`p-4 rounded-full transition-all duration-300 transform hover:scale-105 shadow-lg ${modelLoaded ? 'bg-red-500 hover:bg-red-600 animate-pulse' : 'bg-gray-600 cursor-not-allowed'
                                    }`}
                            >
                                <Play fill="white" size={24} />
                            </button>
                        ) : (
                            <button
                                onClick={stopSession}
                                className="p-4 bg-gray-800 rounded-full hover:bg-gray-700 transition-all duration-300 transform hover:scale-105 shadow-lg border border-red-500/30"
                            >
                                <StopCircle fill="red" className="text-red-500" size={24} />
                            </button>
                        )}
                    </div>

                    {/* Status Badge */}
                    <div className="absolute top-4 left-4 px-3 py-1 rounded-full bg-gray-900/80 backdrop-blur border border-gray-700 text-xs font-mono flex items-center gap-2">
                        <div className={`w-2 h-2 rounded-full ${isCapturing ? 'bg-green-500 animate-pulse' : 'bg-gray-500'}`} />
                        {isCapturing ? 'TRANSLATING' : 'IDLE'}
                    </div>
                </div>

                {/* Right Panel */}
                <div className="space-y-6">
                    {/* Translation Box */}
                    <div className="bg-gray-900/50 rounded-2xl p-6 border border-gray-800 h-[280px] flex flex-col relative group">
                        <div className="flex justify-between items-start mb-4">
                            <h3 className="text-gray-400 text-xs font-bold tracking-wider uppercase">Translation</h3>
                            <button onClick={handleTextToSpeech} className="text-gray-400 hover:text-white transition">
                                <Volume2 size={18} />
                            </button>
                        </div>

                        <div className="flex-1 flex items-center justify-center">
                            <AnimatePresence mode="wait">
                                <motion.div
                                    key={detectedSign}
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: -10 }}
                                    className="text-center"
                                >
                                    <h2 className="text-4xl font-bold bg-gradient-to-br from-white to-gray-400 bg-clip-text text-transparent">
                                        {detectedSign}
                                    </h2>
                                    {confidence > 0 && (
                                        <div className="mt-2 inline-block px-3 py-1 rounded-full bg-blue-500/10 text-blue-400 text-xs font-medium border border-blue-500/20">
                                            {(confidence * 100).toFixed(0)}% Match
                                        </div>
                                    )}
                                </motion.div>
                            </AnimatePresence>
                        </div>
                    </div>

                    {/* Stats & History */}
                    <div className="grid grid-cols-2 gap-4">
                        <div className="bg-gray-900/30 p-4 rounded-xl border border-gray-800">
                            <div className="text-gray-500 text-xs uppercase mb-1">Frame Rate</div>
                            <div className="text-xl font-mono font-bold text-green-400">{fps} fps</div>
                        </div>
                        <div className="bg-gray-900/30 p-4 rounded-xl border border-gray-800">
                            <div className="text-gray-500 text-xs uppercase mb-1">Latency</div>
                            <div className="text-xl font-mono font-bold text-yellow-400">~{latency} ms</div>
                        </div>
                    </div>
                </div>
            </div>

            {/* Transcript Bar */}
            <div className="mt-8 bg-gray-900/50 rounded-xl p-4 border border-gray-800">
                <h4 className="text-gray-500 text-xs uppercase mb-2">Session Transcript</h4>
                <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-hide">
                    {transcript.length === 0 && <span className="text-gray-600 italic text-sm">No activity yet...</span>}
                    {transcript.slice(-10).map((t, i) => (
                        <span key={i} className="px-3 py-1 bg-gray-800 rounded-lg text-sm whitespace-nowrap border border-gray-700">
                            {t}
                        </span>
                    ))}
                </div>
            </div>
        </div>
    );
};

export default Translator;