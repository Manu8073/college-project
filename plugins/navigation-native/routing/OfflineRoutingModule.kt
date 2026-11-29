package com.blindassistnav.routing

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import org.json.JSONObject
import java.io.File
import java.util.PriorityQueue
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Native Android pedestrian A* routing module operating on the locally downloaded
 * Karwar OpenStreetMap graph JSON. Runs 100% offline.
 */
class OfflineRoutingModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private data class GraphNode(
    val id: Long,
    val lat: Double,
    val lon: Double,
  )

  private data class GraphEdge(
    val toNodeId: Long,
    val distanceMeters: Double,
    val costMeters: Double,
    val streetName: String,
  )

  private data class CachedGraph(
    val filePath: String,
    val lastModified: Long,
    val nodes: HashMap<Long, GraphNode>,
    val adj: HashMap<Long, MutableList<GraphEdge>>,
  )

  private var cachedGraph: CachedGraph? = null

  override fun getName(): String = "OfflineRouting"

  @ReactMethod
  fun verifyGraphFile(graphFilePath: String, promise: Promise) {
    Thread {
      try {
        val graph = loadGraph(graphFilePath)
        val result = Arguments.createMap().apply {
          putBoolean("valid", graph.nodes.isNotEmpty() && graph.adj.isNotEmpty())
          putInt("nodeCount", graph.nodes.size)
          putInt("connectedNodeCount", graph.adj.size)
        }
        promise.resolve(result)
      } catch (e: Exception) {
        promise.reject("GRAPH_VERIFY_ERROR", e.message ?: "Failed to verify graph", e)
      }
    }.start()
  }

  @ReactMethod
  fun calculatePedestrianRoute(
    graphFilePath: String,
    startLat: Double,
    startLon: Double,
    endLat: Double,
    endLon: Double,
    promise: Promise,
  ) {
    Thread {
      try {
        val graph = loadGraph(graphFilePath)
        if (graph.nodes.isEmpty() || graph.adj.isEmpty()) {
          promise.reject("EMPTY_GRAPH", "Karwar offline routing graph is empty.")
          return@Thread
        }

        val startNode = findNearestConnectedNode(graph, startLat, startLon)
        val endNode = findNearestConnectedNode(graph, endLat, endLon)

        if (startNode == null || endNode == null) {
          promise.reject("NO_NEARBY_PATH", "Could not find a nearby mapped pedestrian path.")
          return@Thread
        }

        val path = runAStar(graph, startNode.id, endNode.id)
        if (path == null || path.size < 2) {
          promise.reject(
            "NO_ROUTE_FOUND",
            "No connected pedestrian route found between these points in offline data.",
          )
          return@Thread
        }

        val routeMap = buildRouteResult(graph, path)
        promise.resolve(routeMap)
      } catch (e: Exception) {
        promise.reject("ROUTING_ERROR", e.message ?: "Offline routing failed", e)
      }
    }.start()
  }

  @Synchronized
  private fun loadGraph(graphFilePath: String): CachedGraph {
    val file = File(graphFilePath)
    if (!file.exists()) {
      throw IllegalStateException("Offline graph file not found at $graphFilePath")
    }

    val existing = cachedGraph
    if (existing != null &&
      existing.filePath == graphFilePath &&
      existing.lastModified == file.lastModified()
    ) {
      return existing
    }

    val raw = file.readText()
    val root = JSONObject(raw)
    val nodesJson = root.getJSONObject("nodes")
    val waysJson = root.getJSONArray("ways")

    val nodes = HashMap<Long, GraphNode>(nodesJson.length())
    val keys = nodesJson.keys()
    while (keys.hasNext()) {
      val idStr = keys.next()
      val id = idStr.toLong()
      val coords = nodesJson.getJSONArray(idStr)
      nodes[id] = GraphNode(
        id = id,
        lat = coords.getDouble(0),
        lon = coords.getDouble(1),
      )
    }

    val adj = HashMap<Long, MutableList<GraphEdge>>(nodes.size)
    for (i in 0 until waysJson.length()) {
      val way = waysJson.getJSONObject(i)
      val streetName = way.optString("name", "")
      val highway = way.optString("highway", "road")
      val penaltyFactor = pedestrianPenaltyFactor(highway)
      val nodeIds = way.getJSONArray("nodes")

      for (j in 0 until nodeIds.length() - 1) {
        val fromId = nodeIds.getLong(j)
        val toId = nodeIds.getLong(j + 1)
        val fromNode = nodes[fromId] ?: continue
        val toNode = nodes[toId] ?: continue
        val dist = haversineMeters(fromNode.lat, fromNode.lon, toNode.lat, toNode.lon)
        if (dist <= 0.0) continue

        val cost = dist * penaltyFactor
        adj.getOrPut(fromId) { ArrayList() }.add(GraphEdge(toId, dist, cost, streetName))
        adj.getOrPut(toId) { ArrayList() }.add(GraphEdge(fromId, dist, cost, streetName))
      }
    }

    val loaded = CachedGraph(graphFilePath, file.lastModified(), nodes, adj)
    cachedGraph = loaded
    return loaded
  }

  private fun pedestrianPenaltyFactor(highway: String): Double {
    return when (highway) {
      "footway", "pedestrian", "path", "living_street" -> 1.0
      "residential", "unclassified", "service" -> 1.08
      "steps" -> 1.15
      "tertiary", "secondary" -> 1.2
      "primary" -> 1.35
      else -> 1.25
    }
  }

  private fun findNearestConnectedNode(
    graph: CachedGraph,
    lat: Double,
    lon: Double,
  ): GraphNode? {
    var bestNode: GraphNode? = null
    var bestDist = Double.MAX_VALUE
    for ((nodeId, edges) in graph.adj) {
      if (edges.isEmpty()) continue
      val node = graph.nodes[nodeId] ?: continue
      val d = haversineMeters(lat, lon, node.lat, node.lon)
      if (d < bestDist) {
        bestDist = d
        bestNode = node
      }
    }
    return if (bestDist <= 1200.0) bestNode else null
  }

  private fun runAStar(
    graph: CachedGraph,
    startId: Long,
    goalId: Long,
  ): List<Pair<GraphNode, String>>? {
    val goalNode = graph.nodes[goalId] ?: return null

    data class QueueEntry(val nodeId: Long, val fScore: Double)

    val openSet = PriorityQueue<QueueEntry>(compareBy { it.fScore })
    val gScore = HashMap<Long, Double>()
    val cameFrom = HashMap<Long, Pair<Long, String>>()
    val closed = HashSet<Long>()

    gScore[startId] = 0.0
    val startNode = graph.nodes[startId] ?: return null
    openSet.add(
      QueueEntry(startId, haversineMeters(startNode.lat, startNode.lon, goalNode.lat, goalNode.lon)),
    )

    while (openSet.isNotEmpty()) {
      val current = openSet.poll()?.nodeId ?: break
      if (current == goalId) {
        return reconstructPath(graph, cameFrom, startId, goalId)
      }
      if (!closed.add(current)) continue

      val currentG = gScore[current] ?: Double.MAX_VALUE
      val neighbors = graph.adj[current] ?: continue

      for (edge in neighbors) {
        if (closed.contains(edge.toNodeId)) continue
        val neighborNode = graph.nodes[edge.toNodeId] ?: continue
        val tentativeG = currentG + edge.costMeters
        if (tentativeG < (gScore[edge.toNodeId] ?: Double.MAX_VALUE)) {
          cameFrom[edge.toNodeId] = Pair(current, edge.streetName)
          gScore[edge.toNodeId] = tentativeG
          val h = haversineMeters(neighborNode.lat, neighborNode.lon, goalNode.lat, goalNode.lon)
          openSet.add(QueueEntry(edge.toNodeId, tentativeG + h))
        }
      }
    }
    return null
  }

  private fun reconstructPath(
    graph: CachedGraph,
    cameFrom: HashMap<Long, Pair<Long, String>>,
    startId: Long,
    goalId: Long,
  ): List<Pair<GraphNode, String>> {
    val reversed = ArrayList<Pair<GraphNode, String>>()
    var current = goalId
    while (current != startId) {
      val prev = cameFrom[current] ?: break
      val node = graph.nodes[current] ?: break
      reversed.add(Pair(node, prev.second))
      current = prev.first
    }
    graph.nodes[startId]?.let { reversed.add(Pair(it, "")) }
    reversed.reverse()
    return reversed
  }

  private fun buildRouteResult(
    graph: CachedGraph,
    path: List<Pair<GraphNode, String>>,
  ): WritableMap {
    val polyline: WritableArray = Arguments.createArray()
    for ((node, _) in path) {
      val coord = Arguments.createArray()
      coord.pushDouble(node.lon)
      coord.pushDouble(node.lat)
      polyline.pushArray(coord)
    }

    val steps: WritableArray = Arguments.createArray()
    var totalDistance = 0.0
    var segmentStartIndex = 0
    var segmentDistance = 0.0

    for (i in 1 until path.size) {
      val prevNode = path[i - 1].first
      val currNode = path[i].first
      val stepDist = haversineMeters(prevNode.lat, prevNode.lon, currNode.lat, currNode.lon)
      totalDistance += stepDist
      segmentDistance += stepDist

      val isLast = i == path.size - 1
      var turnType: String? = null

      if (!isLast && i >= 1) {
        val nextNode = path[i + 1].first
        val b1 = bearingDegrees(prevNode.lat, prevNode.lon, currNode.lat, currNode.lon)
        val b2 = bearingDegrees(currNode.lat, currNode.lon, nextNode.lat, nextNode.lon)
        val delta = normalizeAngle(b2 - b1)

        if (delta > 35.0 && delta <= 135.0 && segmentDistance >= 12.0) {
          turnType = if (delta < 55.0) "slight_right" else "right"
        } else if (delta < -35.0 && delta >= -135.0 && segmentDistance >= 12.0) {
          turnType = if (delta > -55.0) "slight_left" else "left"
        }
      }

      if (turnType != null || isLast) {
        val streetName = path[i].second
        val maneuver = if (isLast && turnType == null) "arrive" else (turnType ?: "straight")
        val instruction = formatInstruction(maneuver, streetName, segmentDistance)
        val anchor = path[segmentStartIndex].first

        steps.pushMap(
          Arguments.createMap().apply {
            putString("instruction", instruction)
            putDouble("distanceMeters", (segmentDistance * 10.0).roundToInt() / 10.0)
            putDouble("durationSeconds", (segmentDistance / 1.25).roundToInt().toDouble())
            putDouble("latitude", anchor.lat)
            putDouble("longitude", anchor.lon)
            putString("maneuverType", maneuver)
          },
        )
        segmentStartIndex = i
        segmentDistance = 0.0
      }
    }

    val finalNode = path.last().first
    steps.pushMap(
      Arguments.createMap().apply {
        putString("instruction", "You have reached your destination.")
        putDouble("distanceMeters", 0.0)
        putDouble("durationSeconds", 0.0)
        putDouble("latitude", finalNode.lat)
        putDouble("longitude", finalNode.lon)
        putString("maneuverType", "arrive")
      },
    )

    return Arguments.createMap().apply {
      putString("mode", "offline")
      putDouble("totalDistanceMeters", (totalDistance * 10.0).roundToInt() / 10.0)
      putDouble("estimatedDurationSeconds", (totalDistance / 1.25).roundToInt().toDouble())
      putArray("polyline", polyline)
      putArray("steps", steps)
    }
  }

  private fun formatInstruction(maneuver: String, streetName: String, distMeters: Double): String {
    val onto = if (streetName.isNotBlank()) " onto $streetName" else ""
    val distStr = "${distMeters.roundToInt()} meters"
    return when (maneuver) {
      "left" -> "Walk $distStr, then turn left$onto."
      "right" -> "Walk $distStr, then turn right$onto."
      "slight_left" -> "Walk $distStr, then keep slightly left$onto."
      "slight_right" -> "Walk $distStr, then keep slightly right$onto."
      "arrive" -> "Walk straight for $distStr toward your destination."
      else -> "Walk straight$onto for $distStr."
    }
  }

  private fun haversineMeters(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val r = 6371000.0
    val dLat = Math.toRadians(lat2 - lat1)
    val dLon = Math.toRadians(lon2 - lon1)
    val a =
      sin(dLat / 2) * sin(dLat / 2) +
        cos(Math.toRadians(lat1)) * cos(Math.toRadians(lat2)) *
        sin(dLon / 2) * sin(dLon / 2)
    val c = 2 * atan2(sqrt(a), sqrt(1 - a))
    return r * c
  }

  private fun bearingDegrees(lat1: Double, lon1: Double, lat2: Double, lon2: Double): Double {
    val phi1 = Math.toRadians(lat1)
    val phi2 = Math.toRadians(lat2)
    val dLon = Math.toRadians(lon2 - lon1)
    val y = sin(dLon) * cos(phi2)
    val x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLon)
    return (atan2(y, x) * 180.0 / PI + 360.0) % 360.0
  }

  private fun normalizeAngle(angle: Double): Double {
    var a = angle % 360.0
    if (a > 180.0) a -= 360.0
    if (a < -180.0) a += 360.0
    return a
  }
}

