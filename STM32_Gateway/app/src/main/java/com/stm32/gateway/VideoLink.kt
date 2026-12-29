package com.stm32.gateway

import android.content.Context
import android.graphics.Matrix
import android.util.Size
import android.os.Handler
import android.os.Looper
import android.view.Surface
import okhttp3.*
import org.json.JSONObject
import org.webrtc.*

class VideoLink(context: Context, private val client: OkHttpClient, private val request: Request,
                private val retryUpload: (Long) -> Unit) {
    init {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context.applicationContext).createInitializationOptions())
    }

    private val main = Handler(Looper.getMainLooper())
    private val egl = EglBase.create()
    private val factory: PeerConnectionFactory
    private val source: VideoSource
    private val track: VideoTrack
    private val texture = SurfaceTextureHelper.create("DroneVideo", egl.eglBaseContext)
    private var surface: Surface? = null
    private val matrixValues = FloatArray(9)
    private val identity = Matrix()
    private var socket: WebSocket? = null
    private var peer: PeerConnection? = null
    private var photoPriority = false
    private var servers = emptyList<PeerConnection.IceServer>()
    private var generation = 0
    private var remoteSet = false
    private val pending = mutableListOf<IceCandidate>()
    private var closed = false

    init {
        factory = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .createPeerConnectionFactory()
        source = factory.createVideoSource(false)
        track = factory.createVideoTrack("rear", source)
        source.capturerObserver.onCapturerStarted(true)
        texture.startListening(::forwardFrame)
        connect()
    }

    fun previewSurface(size: Size): Surface {
        surface?.release()
        texture.setTextureSize(size.width, size.height)
        return Surface(texture.surfaceTexture).also { surface = it }
    }

    private fun forwardFrame(frame: VideoFrame) {
        val buffer = frame.buffer as VideoFrame.TextureBuffer
        buffer.transformMatrix.getValues(matrixValues)
        if (!CameraGeometry.swapsAxes(matrixValues[Matrix.MSCALE_X], matrixValues[Matrix.MSKEW_Y])) {
            source.capturerObserver.onFrameCaptured(frame)
            return
        }

        // Keep the existing texture and its orientation. A quarter turn swaps
        // the visible dimensions, so report those to the encoder without copying pixels.
        val upright = buffer.applyTransformMatrix(identity, buffer.height, buffer.width)
        val corrected = VideoFrame(upright, frame.rotation, frame.timestampNs)
        try {
            source.capturerObserver.onFrameCaptured(corrected)
        } finally {
            corrected.release()
        }
    }

    private fun connect() {
        if (closed) return
        GatewayService.networkStatus = "Connecting to relay"
        socket = client.newWebSocket(request, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                main.post {
                    if (socket === webSocket) runCatching { signal(JSONObject(text)) }
                        .onFailure { webSocket.cancel() }
                }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = lost(webSocket)
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                lost(webSocket)
            }
        })
    }

    private fun lost(ws: WebSocket) {
        main.post {
            if (ws !== socket) return@post
            socket = null
            reset()
            GatewayService.networkStatus = "Relay offline · retrying"
            main.postDelayed({ connect() }, 4000)
        }
    }

    private fun send(message: JSONObject) { socket?.send(message.toString()) }
    fun report(id: Long, status: String, failed: Boolean = false, stage: String = "capture") {
        GatewayService.photoStatus = status
        send(JSONObject().put("type","capture").put("id",id).put("stage",stage)
            .put("status",status).put("failed",failed))
    }

    private fun signal(msg: JSONObject) {
        when (msg.getString("type")) {
            "retryUpload" -> retryUpload(msg.getLong("id"))
            "offline" -> {
                reset()
                GatewayService.networkStatus = "Relay online · waiting for monitor"
            }
            "ready" -> {
                reset()
                val array = msg.getJSONArray("iceServers")
                servers = List(array.length()) { index ->
                    val item = array.getJSONObject(index)
                    PeerConnection.IceServer.builder(item.getString("urls"))
                        .setUsername(item.optString("username")).setPassword(item.optString("credential"))
                        .createIceServer()
                }
                GatewayService.networkStatus = "Monitor connected"
            }
            "offer" -> answer(msg.getString("sdp"))
            "ice" -> {
                val json = msg.getJSONObject("candidate")
                val ice = IceCandidate(json.getString("sdpMid"), json.getInt("sdpMLineIndex"), json.getString("candidate"))
                if (remoteSet) peer?.addIceCandidate(ice) else pending.add(ice)
            }
        }
    }

    private fun answer(sdp: String) {
        val current = generation
        fun dispatch(action: () -> Unit) { main.post { if (current == generation) action() } }
        val config = PeerConnection.RTCConfiguration(servers)
        val pc = checkNotNull(factory.createPeerConnection(config, object : PeerConnection.Observer {
            override fun onIceCandidate(ice: IceCandidate) = dispatch {
                val json = JSONObject().put("sdpMid",ice.sdpMid).put("sdpMLineIndex",ice.sdpMLineIndex)
                    .put("candidate",ice.sdp)
                send(JSONObject().put("type","ice").put("candidate",json))
            }
            override fun onIceConnectionChange(state: PeerConnection.IceConnectionState) = dispatch {
                GatewayService.networkStatus = "Video · $state"
                if (state == PeerConnection.IceConnectionState.FAILED) socket?.cancel()
            }
            override fun onSignalingChange(state: PeerConnection.SignalingState) {}
            override fun onIceConnectionReceivingChange(receiving: Boolean) {}
            override fun onIceGatheringChange(state: PeerConnection.IceGatheringState) {}
            override fun onIceCandidatesRemoved(candidates: Array<IceCandidate>) {}
            override fun onAddStream(stream: MediaStream) {}
            override fun onRemoveStream(stream: MediaStream) {}
            override fun onDataChannel(channel: DataChannel) {}
            override fun onRenegotiationNeeded() {}
        }))
        peer = pc
        pc.addTrack(track, listOf("camera"))
        val observer = object : SdpObserver {
            override fun onSetSuccess() = dispatch {
                if (!remoteSet) {
                    remoteSet = true
                    pending.forEach { pc.addIceCandidate(it) }
                    pending.clear()
                    pc.createAnswer(this, MediaConstraints())
                } else {
                    applyVideoBitrate(pc)
                    send(JSONObject().put("type","answer").put("sdp",pc.localDescription.description))
                }
            }
            override fun onCreateSuccess(description: SessionDescription) = dispatch {
                pc.setLocalDescription(this, description)
            }
            override fun onCreateFailure(error: String) = dispatch { socket?.cancel() }
            override fun onSetFailure(error: String) = dispatch { socket?.cancel() }
        }
        pc.setRemoteDescription(observer, SessionDescription(SessionDescription.Type.OFFER, sdp))
    }

    fun prioritizePhotos(enabled: Boolean) {
        photoPriority = enabled
        peer?.let(::applyVideoBitrate)
    }

    private fun applyVideoBitrate(pc: PeerConnection) {
        if (photoPriority) pc.setBitrate(100_000, 200_000, 300_000)
        else pc.setBitrate(150_000, 1_500_000, 3_000_000)
    }

    private fun reset() {
        generation++
        remoteSet = false
        pending.clear()
        peer?.dispose()
        peer = null
    }

    fun close() {
        closed = true
        socket?.cancel()
        socket = null
        reset()
        texture.stopListening()
        source.capturerObserver.onCapturerStopped()
        surface?.release()
        texture.dispose()
        track.dispose()
        source.dispose()
        factory.dispose()
        egl.release()
    }
}
