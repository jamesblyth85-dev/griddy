# Griddy v1.0

**Rain on a grid, in 3D: see where the runoff goes.**

Griddy rains a storm onto a ground surface and shows what the runoff does over time: it fills
the low points, spills, and runs across the site. Add a pit and pipe network and part of the
flow goes underground. It is a single page that runs in the browser: nothing is uploaded
anywhere, and it works offline once loaded (only searching for a site, the aerial photo and the
IFD look-up need a connection).

**Live tool:** open `index.html` (on GitHub Pages it is the page at this folder's URL).
Search for a Queensland address, or press **Try the demonstration catchment**, then **Run**,
to see it working.

Griddy shares Groundwork's workspace, so it reads as part of the same suite as Groundwork,
Sandpit, Mosh Pit and Crosscut: the same dark palette, terracotta accent, narrow type and
brand mark style.

## What it does

- **Search for a site:** type a Queensland address or a lot on plan. Griddy finds it in the
  State's address points, the way Groundwork does, and opens a full-screen map of the place: the
  aerial photo, the State's contours with their levels written on, and the lot boundaries. Drag
  to move about and scroll or pinch to zoom; the pictures are fetched afresh for wherever you
  look. Press **Draw the simulation area**, click round its edge (or use the lot, or the whole
  view) and **Finish**: the ground for that area is fetched, trimmed to it, and shown in 3D with
  the aerial laid on it, ready to run.
- **Ground for a searched site:** the State's LiDAR ground model where it has one (bare-earth
  levels 1 m apart, a small download; the 30 m SRTM model elsewhere). Choose **Contours** on the
  start screen to build it from the State's contour lines instead, as Groundwork fetches them
  (1 m, otherwise 5 m or 10 m): a far bigger download, because the State sends each contour
  line whole.
- **Surface:** a DEM as GeoTIFF, ESRI ASCII grid (.asc) or XYZ points; a TIN as LandXML, or DXF or
  DWG 3D faces (a DXF or DWG is asked whether it is the existing surface or a design surface); or a
  Sandpit (.spt) or Groundwork project with its surface.
- **A surface on a searched site:** its coordinates are settled as Groundwork does: what the file
  says, or the system that puts it on the site, converted exactly to the site's GDA2020 MGA (from
  GDA94 / MGA94, another zone, or latitude and longitude); or a local survey datum, placed by fitting
  the lot boundary in it (or in a survey DXF or DWG you pick) to the property boundary and checked against
  the LiDAR levels. Then it can be merged over the LiDAR: its levels replace the ground where the file
  has them, and everything round them stays. The step where they meet is reported.
- **The start:** a street map of Brisbane (MapLibre, OpenFreeMap / OpenStreetMap, as Groundwork's
  locality plan). Pan and zoom to a site and click its lot, or search: the map flies down to the address
  before the site map opens.
- **Catchment to the lot:** on the search map, works out the land that drains onto the lot from the
  State's ground model (pits filled) and simulates it with a 20 m band round it; the catchment is a blue
  dashed line on the model.
- **Rainfall for a new area:** after a new simulation area, Griddy asks whether to download all the
  rainfall for the site from the ARR Data Hub, import your own, or use the built-in Brisbane CBD table.
- **Surfaces in order:** merged surfaces are listed top to bottom under **Surface**, over the State's
  LiDAR, as in Groundwork: the higher one wins where they overlap. Move them up or down, untick one to
  leave it out for a while, or remove it. Their extents are outlined in red on the model (a layer).
  Importing another existing surface asks whether to put it on top of the others or replace them.
- **Your own aerial:** under **Surface**, import a GeoTIFF (or a TIFF with its .tfw); it is laid over
  the State's aerial, converted from GDA94 or another zone. With no aerial the ground is tinted.
- **Right-click a pad** for its name, level, corner levels, batters, cut and fill, and its outline.
- **Storms 1 EY to 0.05% AEP:** the **+** at the top offers each, at the duration chosen.
- **Pits and pipes:** from a Sandpit or Groundwork project, or a LandXML pipe network. Inlet
  pits take water from the surface, pipes carry it on up to their capacity, and it comes back
  out at the outlets.
- **The council's network, by itself:** once the simulation area of a searched site is built,
  Griddy fetches the stormwater pits and pipes the council publishes as open data (the services
  Groundwork draws: Brisbane, Moreton Bay, Logan, Redland, Toowoomba, Noosa, Sunshine Coast and
  Gold Coast) and joins them into a network for that area. Recorded invert levels and pit types
  are used first; what is not recorded is filled in and listed under **Network**, and marked in
  the pit and pipe tables. **Use the network's capacity in the simulation** switches it in or out,
  so the same storm can be run with and without it.
- **From Groundwork or Sandpit:** a simulation area sent from either of them (a link ending in
  `#gw=…` with the area, the site and the address) opens Griddy straight on that area: the ground
  is fetched, the buildings and the council's network come, the view goes to 3D and the selected
  storm starts.
- **Earthworks, before and after:** under **Earthworks**, draw a pad on the model the way Sandpit
  does (click the corners; it is flat on top, at the level where its cut and fill balance and at
  least 0.5 m above the ground at its lowest corner; then set its level and its batter slope;
  **Balance cut and fill** sets it again), or import the pads of a Sandpit or
  Groundwork project, or a design surface (LandXML, DXF 3D faces, GeoTIFF, .asc, XYZ). The
  earthworks become the ground, with batters out to the existing ground, and cut and fill are
  reported. They show on the model as hatched earth, never the aerial photo. **Run before and after** runs the selected storm on the existing ground and then with
  the earthworks; the heat maps then show water level, depth, velocity and D × V, each before,
  after and as the change (the change in water level is the afflux). **Save the report (.pdf)**
  makes an A3 PDF: a summary page (the earthworks, the highest rise and where, the areas that
  rise 10, 50 and 100 mm) and a sheet for each of the four.
- **Check dams:** under **Earthworks**, **Draw a check dam** across a flow path and give it a
  height. Its crest is level, that height above the lowest ground it crosses; water builds up
  behind it and spills over as over a weir. **Run before and after** then maps velocity, depth
  and level with and without the dams.
- **Buildings of your own:** **Draw a building** under **Surface** adds a footprint, 3 m high to
  start with. Right-click any building (press and hold on a phone) to raise or lower it, adjust
  its footprint by dragging its corners, remove it, or give it an undercroft: you are asked for
  the clear height, and water then passes beneath the building up to that height. With the
  aerial on, each roof wears the photograph.
- **Flow gauges:** under **Results**, **Draw a flow gauge** across a flow path. Every step of the
  run the flow across each cell face the line crosses is added up (on the processor or the
  graphics card alike), with the flow in any pipe that passes under it, and kept as a
  hydrograph: peak, time of peak, volume, and the same before and after any works. In 3D the
  gauge stands as a see-through screen with a flood depth marker giving the flow and depth as
  the storm plays; on the heat map sheets it is a dashed blue line. A gauge drawn after a run is
  worked out from the saved frames (within about 5%) until the storm is run again. The
  hydrographs save as CSV, and with the project.
- **Drawing the network:** under **Network**, **Add pits**, **Draw pipes** from pit to pit (each
  click carries the line on), or **Draw a culvert** (a headwall at each end, a round or box
  barrel between, any number of barrels, inverts on the ground at its ends, turned to run
  downhill). Right-click any pit or pipe to change its levels, type, size or barrels, or remove
  it.
- **Building sides** take the colour of the aerial photo just outside them.
- **Layers:** the Layers list beside the view switches each kind of thing on or off: the aerial
  photo, contours, lot boundaries, the site lot and simulation area, earthworks, buildings,
  walls, check dams, flow gauges, depth points, pits and pipes, pit names, the arrows at pits,
  the water, flow tracers and rain. It changes what is drawn, in 3D and on the heat maps, and
  is saved with the project; the model is the same either way. The group folds away.
- **Editing pits and pipes:** right-click any pit or pipe, the council's or one drawn here. A
  pit: name, type and size (a standard size, or typed: "3.6 m lintel", "1200 × 900", "1050
  dia"), with the weir length and opening that gives. A pipe: shape (round or box), size,
  barrels, material and Manning's n, its inverts, or **Turn it round** where the data has it
  running the wrong way. **Drag a pit** to move it; its pipes go with it (Ctrl+Z puts it back).
  A council asset changed by hand keeps what it came with, and **Put it back as recorded**
  restores it.
- **Inverts set by hand:** right-click a pit or a pipe to correct an invert level where the
  council's record is plainly wrong. What it came with is kept and can be put back.
- **Arrows at the pits:** while a storm plays, white arrows close in on every pit that is taking
  water, orange arrows spread from one where water is coming back up, and yellow arrows stream
  out of every pipe outlet that is flowing.
- **Projects:** **File → Save the project** (Ctrl+S) keeps the whole model in a `.griddy` file:
  the ground, the site and its aerial photo, buildings, walls, earthworks and check dams, pits
  and pipes, rainfall and storms, every setting, and every finished run (packed with gzip).
  **Open a project** (Ctrl+O, the start screen, or drop the file on the page) builds the model
  again as it was, and the runs play back at normal speed without simulating again.
- **Sources and the model record:** the **Sources** pane lists everything the model is built
  from, each with where it came from and its link. **Print the report** gives the full record:
  every source and link, how the data was worked into the model, the methods and their
  references, every setting, the IFD table and storms in use, the pits and pipes with what was
  assumed, and the results so far. **Save it (.html)** keeps the same report as a web page.
- **Cell size:** any model can be stepped down to the finest cell its size allows, from 50 m to
  0.1 m, up to 10 million cells on a desktop (450,000 on a phone); sizes that would go over are
  greyed out. Auto takes the size that brings the model nearest 80,000 cells (never finer than
  0.5 m). A fine run is slow, but it only has to be made once: the frames are kept, and
  **Replay** plays them back at normal speed.
- **On the graphics card:** where the browser can compute on the graphics card (WebGL2 with
  floating-point textures), the surface flow is worked there, every cell at once: the same
  equations and the same answers as on the processor, to within the last millimetre. The pits
  and pipes stay on the processor. A few steps of each are timed at the start of a run and the
  faster makes it. Under **Model → Graphics card** the card can be turned off (kept on the
  computer for every project); a card of its own (NVIDIA, AMD Radeon RX, Intel Arc) is always
  used, one built into the processor only where it is faster. A web page cannot choose between
  two cards: where the browser draws with the built-in one, the section says so and how to set
  Windows to give the browser the high-performance card. On a 20 ha site at
  0.5 m (810,000 cells) a 30 minute storm took 30 seconds on an RTX 3070, and at 0.25 m
  (3.2 million cells) 2.3 minutes. If the card drops a
  run part way, the run starts again on the processor.
- **Flow in the pipes:** while a storm plays, white streaks run down every pipe that is carrying
  water (seen through the ground), as they do over the surface, faster where the flow is faster.
- **Long section of a line of pipes:** right-click a pipe or a pit and press **Long section** (or
  click a pipe's row under **Network**) for the long section of its line, from the top of the line to the outlet: the
  ground, the pits and pipes, the water in them moving, and a hydraulic grade line now and at
  each pipe's peak flow. It follows the storm as it plays. The solver carries flows, not a
  grade line, so the line is worked back up from those flows (normal depth part full, friction
  slope when full or drowned, the pit loss at each pit, no higher than the water at the
  surface): a guide, not a pressure-flow analysis.
- **Pit and pipe details:** rest the pointer on a pit or a pipe in the 3D or plan view (or tap
  it) for what it is: kind and size, levels, grade and full-bore capacity, the council's own
  description, what was assumed about it, and, once a storm has run, what it is carrying now
  and its peak. On a heat map the pit or pipe under the pointer is named in the same box as the
  depth.
- **Buildings:** the Queensland Government's building outlines (traced from LiDAR) are fetched
  with the site and stood on the model as blocks 3 m high (the height can be changed, and they
  can be switched out). Flow goes round them.
- **Walls:** **Draw a wall** under Surface, click along its line on the model and double-click
  to finish. No water crosses a wall, at any depth.
- **Rainfall:** Brisbane design storms are built in (BoM 2016 IFD, Brisbane CBD). For another site,
  **Get the rainfall from the ARR Data Hub** fetches the IFD depth tables, the temporal patterns for
  the region, the storm losses and the median pre-burst depths at the middle of the surface
  (or a latitude and longitude you type): the Data Hub's default table for the place on the 2030 and
  1961-1990 baselines, and each dataset behind it (BoM 2016, and QRA SEQ 2025 in south-east
  Queensland). You choose which one the storms use. The request goes through a small relay (a
  Cloudflare Worker), because the Data Hub does not let web pages read its answers directly; only the
  latitude and longitude are sent. If neither can be reached from the page,
  open its results in a new tab, save them and import the file. You can also import a BoM IFD CSV,
  the ARR Data Hub temporal patterns (the Point_….zip as downloaded, or the CSV in it), or a recorded
  storm as CSV. The Data Hub losses are used only when you press **Use these losses for the pervious
  ground** (the Data Hub gives them for rural catchments); with the pre-burst depths, each design storm
  then runs with the storm initial loss less its median pre-burst (Model pane). **Print the rainfall
  report** sets out every rainfall input with a map of the place.
- **Storm events:** keep several, each with its own results, and toggle between them.
- **3D and plan views:** depth, velocity, water level and ARR flood hazard, at a time or as the
  maximum over the storm; flow tracers, falling rain, a time slider, and the depth over time at
  any point you click.
- **Heat maps:** flat plan maps of depth, velocity or depth × velocity at the critical times of
  the storm, in hard colour bands with the legend down the side, on a sheet you can save.
- **Exports:** maximum depth grid (.asc), results (.csv), a picture of the view and the heat map
  sheet (.png). Each carries the version and iteration.
- **Flood drawing for CAD (.dwg):** the edge of the water and a line at each depth band of the
  deepest water, the ground contours at their levels, and the pits, pipes, buildings and works,
  each on its own layer, in the surface's coordinates (AutoCAD 2018 format, written in the page).
- **Civil 3D surfaces:** a DWG from Civil 3D keeps its surfaces as Civil 3D objects, not 3D faces.
  They are read from the drawing and listed, to choose the one to bring in as the ground or the design.

## How it works

- **Surface flow:** square cells, with the local inertial form of the shallow water equations
  (Bates et al. 2010; de Almeida et al. 2012), Manning friction and an adaptive time step.
  Volume is conserved, and the balance is reported with the results.
- **Losses:** initial and continuing loss on the pervious share of the surface.
- **Pits:** weir or orifice, whichever is less, reduced by a blockage factor.
- **Pipes:** each carries what arrives up to its full-bore Manning capacity under the head
  available; what will not fit stays on the surface or comes back up at the pit. Box culverts
  and pipes of several barrels carry what their whole section carries.
- **A network from council open data:** the councils publish lines and points, not a network.
  Each pipe end is joined to the pit it sits on (within 1 m); ends that meet with no pit get a
  joint, and a pipe that ends on the run of another is joined to it there. The recorded
  upstream and downstream inverts are not always at the ends the line is drawn from, so each
  pair is laid the way that agrees with the ground and with the levels of the pipes it meets.
  Pipes run from their higher invert to their lower; with no levels, away from an inlet, then
  with the fall of the ground or the way the line was drawn, and every pit is left with one way
  out. Missing values are filled in: an invert from the pit's own invert, otherwise 0.6 m of
  cover and 0.5% fall; a 2.4 m lintel; a 900 × 600 grate; 375 mm for a gully connection (Brisbane
  records a 100 mm placeholder on most of them); the largest incoming pipe for any other unknown
  size. A line that ends on the model with no pit is an outlet; one that leaves the area takes
  its water out of the model. Logan gives depths to invert, not levels: they are taken below the
  ground model. Roof water lines are left out.
- **Buildings:** every cell whose middle is inside a building outline is lifted by the building
  height for the solver (the ground itself is not changed), so flow goes round and the rain that
  lands on a roof runs off its edges.
- **Walls:** a wall shuts the faces between the cells it passes between (a face is shut when
  the line joining the two cell middles crosses the wall), so no path round is left open and
  the wall takes up no room of its own.
- **Roughness by surface type:** Manning's n for each cell, from the State's land use mapping (QLUMP) under
  OpenStreetMap's roads, paths, parks, bush, water and buildings, the State's building outlines and any areas
  imported (DXF/DWG layers, GeoJSON). Laid up to 4 × 4 samples a cell; each cell takes the mean n of its samples,
  and each face the mean of the cells either side.
- **Hazard:** H1 to H6 by the combined curves of ARR 2019 Book 6 Chapter 7.
- **Ground from contours:** from each cell, sixteen lines are looked along both ways to the
  first contour each way; a line that finds two different levels gives a level by proportion,
  and the steepest lines count most. A gully floor therefore falls from one contour to the
  next and is not dammed at the level of the contour either side.

## What it is not

Griddy is for a first look at how a site behaves. It is not a design model: there is no
hydraulic grade line through the network, no storage or travel time in the pipes, and one
roughness and one loss setting for the whole surface. The LiDAR ground model is bare earth at
1 m: kerbs and narrow drains are only partly in it, and a gap between two buildings narrower
than a cell may close or stay open depending on where the cells fall. A network built from
council open data is a first pass at the capacity in the ground, not a survey: it is only as
good as what the council has mapped, pipes that come in from outside the area bring no water
with them, and every value that was filled in is an assumption. Ground built from
contours holds nothing smaller than the contour interval, and a hilltop or the floor of a
hollow is flat at its last contour. Water reaching the edge of the simulation
area leaves the model, and nothing runs on from outside it. Check anything that matters in DRAINS,
TUFLOW or HEC-RAS.

## Rebuilding from source

The sources are in `src/`. Two libraries are bundled, as Groundwork does: LibreDWG (libredwg-web, WebAssembly, GPL-3.0) from `src/vendor_dwg.html` to read DWG files, and MapLibre GL JS (BSD-3-Clause) from `src/vendor_ml.html` for the street map at the start; see `LICENSES.txt`. With Python 3:

```
cd src
python3 build.py 33   # writes ../index.html, stamped with the iteration number given
```

## Data

Built-in rainfall: Bureau of Meteorology 2016 design rainfall (IFD) for Brisbane CBD.
IFD tables for other places: ARR Data Hub (data.arr-software.org). BoM IFD (2016) © Commonwealth of
Australia (Bureau of Meteorology), CC BY 4.0. The enveloped and rebaselined tables are the Data Hub's
adaptations and are not endorsed by the Bureau.
Addresses, lot boundaries, ground model, contours and aerial imagery, when a site is searched
for: © State of Queensland (Department of Resources), CC BY. The ground model includes material
© Commonwealth of Australia (Geoscience Australia).
Building outlines: © State of Queensland, CC BY (generated from LiDAR).
Stormwater pits and pipes: the open data of Brisbane City Council, City of Moreton Bay, Logan
City Council, Redland City Council, Toowoomba Regional Council, Noosa Shire Council, Sunshine
Coast Council and City of Gold Coast, each under its own open data licence. The councils map
their assets and do not warrant the levels and sizes recorded.

---

Created by James Blyth using Claude.
