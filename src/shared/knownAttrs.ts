/**
 * Curated dictionary of known retailer specification attribute names (Home Depot, Lowe's, Target,
 * JCPenney, Sam's Club, Costco, Walmart) used to split space-delimited and zero-space-delimited
 * specification blocks accurately without punctuation delimiters.
 *
 * Indexed into a reversed-character trie by {@link matchKnownAttrSuffix} for O(keyLength) suffix
 * lookup per colon.
 */

const KNOWN_ATTR_RAW = `
# of Controllers
# of Heated Zones
# Pieces In Set
1-Hole Sink Compatible
2-Hole Sink Compatible
3-Hole Sink Compatible
Above Sink Installation
AC Adapter Included
AC Rating
AC Voltage
AC/DC
AC\\DC
Access Method
Access Type
Accessories Included
Accessory Change System
Accessory Fitment
Accessory Type
Accessory Use Type
Accommodates Pole Size
Acoustic
ACQ Approved
ACQ Coated
Activation Method
Actual Blind/Shade Width (In.)
Actual Color Temperature (K)
Actual Depth (Inches)
Actual Door Height (in.)
Actual Door Width (in.)
Actual Height (Inches)
Actual Inner Diameter (Inches)
Actual inside diameter (in.)
Actual Length (Feet)
Actual Length (Inches)
Actual Outer Diameter (Inches)
Actual outside diameter (in.)
Actual Product Depth (in.)
Actual Product Height (in.)
Actual Product Length (ft.)
Actual Product Thickness (in.)
Actual Product Width (in.)
Actual Thickness (Inches)
Actual Thickness (Millimeters)
Actual Tree Height (ft.)
Actual Width (Feet)
Actual Width (Inches)
ADA Compliant
Address Numbers Included
Adhesion Method
Adhesive
Adjustable
Adjustable closing speed
Adjustable Head
Adjustable Height Maximum
Adjustable Height Minimum
Adjustable Lamp Head
Adjustable Legs
Adjustable Length
Adjustable Nozzle Position
Adjustable Pattern Control
Adjustable Rod
Adjustable seat height
Adjustable shackle
Adjustable Shelves
Adjustable Water Temperature
Age
Ages
Agitator/Impeller Type
AIC Rating
Air Conditioner Features
Air deflection
Air Delivery SCFM @ 40PSI
Air Delivery SCFM @ 90PSI
Air direction/circulation
Air Filter Depth (in.)
Air Filter Features
Air Filter Size
Air Fry Presets
Air Fry Temperature
Air Fryer Power
Air Inlet Size (in.)
Air Movement (CFM)
Air pump type
Air Purifier Accessory Type
Air Purifier Features
Air Tool Type
Air Treatment Product Type
Air Volume (CFM)
Airflow (CFM)
Alarm
Alarm Included
Alarm Sensor Type
Alarm/Detector Features
Alert Type
All-Natural Ingredients
Allergy Care Formula
Amperage
Amperage (A)
Amperage (amps)
Amps
Amps at High Speed
Anchor Diameter (in.)
Anchor Head Style
Anchor Length (in.)
Angle Mount Capable
ANSI Compliant
ANSI/BHMA Security Grade
ANSI/ISEA Cut Rating
Anti-Drip
Antibacterial
Antimicrobial
Antitippers
App Compatibility
Appliance Capabilities
Appliance Category
Appliance Placement
Appliance Series
Appliance Type
Application
Application Location
Application Method
Application Strength
Application Surface
Application Type
Applicator/Tool Type
Approx. dimensions
Approximate Container Volume #
Approximate Depth (ft.)
Approximate Hose Length (ft.)
Approximate Length x Width
Approximate Plank Size (in.)
Approximate Size (ft.)
Approximate Size (WxL)
Approximate Tile Size
Approximate Width (ft.)
Arbor included
Arbor Size
Arbor Size (in.)
Area Coverage Per Roll (sq. ft. for each roll)
Area Heated (sq. ft.)
Arm Rest Type
Arm Style
Arm Type
Arms
Art Material
Art subject
Articulation (posable joints)
Artificial Christmas Tree Species
Assembled
Assembled Depth (in.)
Assembled Depth (Inches)
Assembled Dimensions
Assembled Height (in.)
Assembled Height (Inches)
Assembled size
Assembled Size Dimensions
Assembled Weight
Assembled Weight (lbs.)
Assembled Width (in.)
Assembled Width (Inches)
Assembly
Assembly Details
Assembly Required
Assembly Type
ASTM Standard Code
Attached Saucer
Attachment Method
Audible Alarm
Auger Type
Auto-iQ Features
Automatic Shut-Off
Automotive Part Type
Auxiliary Ports Included
Average Life (hours)
Average Windows Covered
Back Height (in.)
Back of Curtain Color
Back Plate Width (Inches)
Back Type
Backing
Backing Material
Backing Type
Backplate Shape
Backset Size (in.)
Backsplash Height (in.)
Backsplash Included
Backsplash type
Bag Capacity Unit of Measure
Bag Capacity/Dry Volume (cu. ft.)
Bag Size
Bag thickness (mil)
Bag Type
Bag Weight (lb.)
Band Saw Type
Bandwidth Rating
Banner/Flag Type
Bar Length (in.)
Bar Type
Bare Tool
Barrier Type
Base Color
Base Color Family
Base Height (in.)
Base Length (in.)
Base Material
Base Required
Base Spread (in.)
Base Width (in.)
Basin Depth (in.)
Basin Front to Back Width (in.)
Basin Left to Right Length (in.)
Basin Length (in.)
Basin Top to Bottom Depth (in.)
Basin Width (in.)
Bass Boost
Bath Accessory Type
Bath Product Type
Bath Therapy Type
Bathroom Sink Front to Back Width (In.)
Bathroom Sink Left to Right Length (In.)
Bathroom Sink Top to Bottom Depth (in.)
Bathroom Size
Batt/Roll Size
Batteries Included
Battery
Battery 2
Battery 2 Amp-Hours
Battery Amp Hours
Battery Back-Up
Battery Charge Time (Hours)
Battery Charger Included
Battery Included
Battery Life
Battery Life (hours)
Battery Life (Max)
Battery Operated
Battery Platform
Battery Power Type
Battery Powered
Battery Recharge Time (Hours)
Battery Run Time (min.)
Battery Size
Battery Type
Battery Type Required
Battery Voltage (V)
Battery/Charger
Beam Angle
Beauty Purpose
Bed Size
Bedding Care
Bedding Fiber Content
Bedding Material
Bedding Measurements
Bedding Type
Bell Button Connection Type
Bevel Capacity (degrees)
Bevel Type
Beverage Center Type
Bidet Accessory Type
Bidet Function
Bidet Power Type
Bin Material
Biodegradable
Bit Diameter
Bit Length (in.)
Bit Material
Blackout
Blade Color
Blade Color Family
Blade Diameter (in.)
Blade Edge Type
Blade Finish
Blade Included
Blade Length (in.)
Blade Location
Blade Material
Blade Pitch
Blade Span (in.)
Blade Type
Blade Width (in.)
Blanket Type
Blind Corner
Blower Port
Blower Type
Blows per Minute (BPM)
Bluetooth
Bluetooth Compatibility
Bluetooth Enabled
Board Form
Board Joint Type
Body Jets Included
Bolt Type
Boot Height
Bore hole diameter (in.)
Bore Size
Bore Type
Bottle Storage Capacity
Bowl 1 Front to Back Width (in.)
Bowl 1 Left to Right Length (in.)
Bowl 1 Top to Bottom Depth (in.)
Bowl 2 Front to Back Width (in.)
Bowl 2 Left to Right Length (in.)
Bowl 2 Top to Bottom Depth (in.)
Bowl Height
Bowl Height with Seat
Bowl Height without Seat
Bowl Shape
Bowl Split
Bowl/Seat Shape
Box Material
Box Size
Box Type
BPA-Free
Bracket Type
Brake System
Brand Compatibility
Brand/Model Compatibility
Breaker Box Type
Breaker Type
Brew Strength
Brightness
Bristle Length (in.)
Brush Bristle Type
Brush Head Material
Brush Included
Brush Tool Set
Brush Types Included
Brushless
BTU Cooling Rating (ASHRAE)
BTU Cooling Rating (DOE SACC)
BTU Heat Rating
Bucket capacity (pints)
Bucket Storage or Bucketless
Bucket/Tub Material
Builders Hardware Product Type
Built-In Attachment Storage
Built-In Counter Lip
Built-In Hose Swivel
Built-In Light
Built-In Pump
Built-In Speakers
Built-in Subsonic Filter
Built-In Zigbee
Bulb Base Size
Bulb Color
Bulb Construction
Bulb Diameter (In.)
Bulb Finish
Bulb Material
Bulb Shape
Bulb Type
Bulb Wattage (W)
Bulk Storage Baskets (number)
Bundle Type
Bundling Options
Burner Material
Burner No.2 BTU
Burner No.4 BTU
Burst Pressure (psi)
Butcher Block Countertop Type
Button Shape
CA (CARB) Compliant
CA Carburetor Law Compliant
CA Residents
CA Residents: Prop 65 Warning(s)
Cabinet & Top Assembled weight (lbs)
Cabinet Color
Cabinet Construction
Cabinet Depth (in.)
Cabinet Door Height (in.)
Cabinet Door Type
Cabinet Door Width (in.)
Cabinet Face Width (in.)
Cabinet Finish
Cabinet Frame Type
Cabinet Height (in.)
Cabinet Material
Cabinet Product Type
Cabinet Pull Type
Cabinet Shade
Cabinet Type
Cabinet Width (in.)
Cable Connection
Cable gauge
Cable Length (Feet)
Cable length (ft.)
Cable/Cord Length
California Title 20 Compliant
Camera Connection
Camera Features
Camera Resolution
Camera Technology
Camera Type
Can be Used For Ceilings
Can Capacity
Candle Holder Type
Candle Size Compatibility
Candle style
Cane material
Canless
Canopy Color
Canopy Style
Capacity
Capacity (Cu. Feet)
Capacity (cu. ft.)
Capacity (cu. ft.) - Freezer
Capacity (cu. ft.) - Total
Capacity (fl. oz.)
Capacity (gal.)
Capacity (gallons)
Capacity (L)
Capacity (qt.)
Capacity (Volume)
Capacity of Microwave (cu. ft.)
Capacity of Oven (cu. ft.)
Carbon Filter
Care
Care & Cleaning
Care and Cleaning
Care Instructions
Carpet Cleaner Type
Carrier Type
Carry Handle
Cartridge Valve Type
Case Included
Case Type
Cases Per Pallet
Casing material
Caulk and Sealant Application
CEC Compliant (CA)
Ceiling Cutout Width (Inches)
Ceiling Fan Design
Ceiling Fan Size
Ceiling Tile Style
Center to Center (Millimeters)
Center to Center Measurement (in.)
Center to Center Measurement (mm)
Certifications And Listings
Chain Length (ft.)
Chain Length (in.)
Chain Pitch
Chain Size
Chain Speed (mps)
Chain/Downrod Length (Inches)
Chainsaw Bar Size
Chainsaw File Size
Chainsaw Part/Accessory Type
Chainsaw Type
Chair Back Height (in.)
Chair Back Width (in.)
Chair Seat Depth (in.)
Chair Seat Width (in.)
Chair Style
Chair Type
Chair Weight Capacity (lb.)
Chandelier/Pendant Design
Character
Charcoal Filter
Charge Time (hours)
Charge time (min.)
Charge Time (Minutes)
Charger Included
Charger type
Charging time
Check Valve
Chemical Resistant
Chest Size (In.)
Child Gate Mounting Type
Child Safety
Child Safety Locks
Chlorine reduction (%)
Christmas Theme
Chuck Capacity (in.)
Chuck Size
Chuck Size (In.)
Chuck Type
Circuit Breaker Voltage
Clamp Type
Clamping Strength (lb.)
Claw Type
Clean and Dirty Water Tanks
Cleaning Instructions
Cleaning Path Width
Cleaning Path Width (in.)
Cleaning Tank Capacity (gallons)
Cleaning Tool Type
Cleaning Type
Clearing Width (in.)
Clock Display Type
Clock Face Material
Clock Face Width (in.)
Clock Frame Material
Clock Shape
Clock Width
Closet Design
Closet System Type
Closure
Closure Style
Closure Type
Clothing Product Type
Coating Material
Coffee Appliance Type
Collapsed height (in.)
Collapsible
Collated
Collation Material
Collecting Tank Capacity (gallons)
Collection Name
Collet Size (in.)
Color
Color - Appliance Cabinet
Color - Door Handle(s)
Color Family
Color Rendering Index (CRI)
Color Shade
Color Temperature
Color Temperature (Kelvins)
Color/Finish
Color/Finish Family
Combined Energy Efficiency Ratio (CEER)
Comfort Level
Comforter Length (in.)
Comforter Width (in.)
Commercial
Commercial / Residential
Commercial Use
Commercial/Residential
Common Cooktop Size
Common Height (Inches)
Common Measurement (L x W)
Common Measurement (W x L)
Common Range Hood Size
Common Size (W x H)
Common Width (Inches)
Compatibility
Compatible Appliance Type
Compatible Battery Type
Compatible Bulb Type
Compatible Countertop Type
Compatible Devices
Compatible Gutter Profile
Compatible Install Surface
Compatible Pipe Material
Compatible Pipe Size (In.)
Compatible Trim Kit Available
Compatible Valve Models
Compatible With
Compatible with LED
Compatible With Material
Complies with Federal Lead Guidelines
Component Type
Compressor Tank Capacity (gal.)
Compressor Type
Compressor Volume Rating
Compressor/Air Tool Features
Concealed Trapway
Concentrated or Ready to Use
Concern
Condition
Conductor Material
Conduit Compatibility
Conduit Compatible
Configuration
Connection
Connection 1
Connection 2
Connection 3
Connection size (in.)
Connection Type
Connection Types
Connectivity
Connector Finish
Connector/Contact Type
Construction
Construction Material
Construction Technique
Container Depth (in.)
Container Height (in.)
Container Length (in.)
Container Material
Container Size
Container Top Width (in.)
Container Type
Container Volume
Container Width (in.)
Contains Bleach
Contains Overfill Protection Device
Contains Test Plugs
Contaminants Captured
Contaminants Filtered
Continuous Run
Control Location
Control Type
Controls
Controls Location
Convenience Cooking Controls
Cooking Modes
Cooking Power
Cooktop Compatibility
Cooktop Features
Cooktop Light(s)
Cooktop Size
Cooktop Surface Type
Coolant Type
Cooler Width (in.)
Cooling Area (Sq. Ft.)
Copper Reduction (%)
Cord Color
Cord Covering
Cord Designation
Cord Filling
Cord Length (Feet)
Cord Length (ft.)
Cord Length (in.)
Cord Letter Designation
Cord Style
Cord Thickness (in.)
Cord Type
Corded Tool Type
Corded/Cordless
Cordless
Cordless Tool Type
Cordless/ Corded
Cordless/Corded
Core Type
Corner
Corner Cabinet Type
Corner Installation
Corrosion Resistant
Countertop Finish
Country of Origin
Cover Included
Cover Material
Cover Type
Coverage Area (Sq. Feet)
Coverage Area (sq. ft.)
Coverage Area (sq. ft)
Coverage Area (Sq.Ft)
Coverage Area at 3 In. (sq. ft.)
Coverage Area per Package Quantity
Coverage Area per Roll (Sq. Feet)
Coverage Area Unit of Measure
CPSC Choking Hazard Warnings
Cross Bore Diameter (in.)
Crown Width
Cup Capacity
Cup Fed
Cure Time (hours)
Curtain Length
Curtain Rod Length
Curtain Width
Cushion and Pillow Features
Cushion Color or Pattern
Cushion Thickness (in.)
Cushion Type
Customizable
Cut Strokes per Minute
Cut Type
Cut-Out Below Counter Depth (in.)
Cut-Out Depth (in.)
Cut-Out Front to Back Depth (in.)
Cut-Out Height (in.)
Cut-Out Height (Inches)
Cut-Out Left to Right Width (in.)
Cut-Out Width (in.)
Cutout Height (Inches)
Cutout Length (Inches)
Cutout Template Included
Cutout Width (Inches)
Cuts Through
Cutting Feature
Cutting Height Options
Cutting Options
Cutting Width (in.)
Damp/Wet Rating
Damper Included
Dark Sky
DC Voltage
Deadbolt Bore Hole Diameter (in.)
Deadbolt Cross Bore Diameter (in.)
Deadbolt strike
Deadbolt Strike Height (in.)
Deadbolt Strike Width (in.)
Deadbolt Trim Ring Diameter (in.)
Deadbolt Type
Debris Type
Decibel (Sound) Rating
Decibel Rating (Decibels)
Decibel Rating (Highest Setting)
Decibel Rating (Outdoor)
Deck Material
Deck Plate Included
Deck Type
Deckplate Included
Deco Style
Decor Styles
Decor Type
Decorative
Decorative Accents
Decorative Accessory Category
Decorative Accessory Product Type
Decorative Add-Ins
Decorative Shelving Type
Defrost
Defrost Type
Degree
Degree of Angle
Degree of Motion Detection
Dehumidifier Features & Style
Dehumidifier Use
Dental Care Formula
Deodorizing
Depth
Depth - Door Shut (without Handle) (in.)
Depth (Excluding Handles) (in.)
Depth (in.)
Depth (Inches)
Depth (Including Handles) (in.)
Depth (Including Handles) (Inches)
Depth (Less Door) (in.)
Depth of Bowl (Inches)
Depth with Door Open (Inches)
Depth With Door Open 90 Degrees (in.)
Depth With Door(s) Open 90 Degrees (in.)
Design
Design Style
Detachable Head
Dial/Digital
Diameter
Diameter (End 2)
Diameter (in.)
Diameter (Inches)
Diameter Measurement
Die-Cast Stainless Steel Knobs
Dimension
Dimensions
Dimensions (Collapsed)
Dimensions (Overall)
Dimensions (Packed)
Dimmable
Dimmable Capability
Discharge Flow @ 0 ft. (gallons/hour)
Discharge Flow @ 0 ft. (gallons/min)
Discharge Flow @ 10 ft. (gallons/hour)
Discharge Flow @ 10 ft. (gallons/min)
Dishwasher Safe
Dishwasher Size
Dishwasher-Safe
Disinfectant
Dispenser Features
Dispenser Location
Display Type
Display width (in.)
Displays Temperature
Disposal Feed
Diverter type
DLC Listing
Doll eye color
Doll Theme
Door Configuration
Door Finish
Door Glass Thickness (in.)
Door Handing
Door Handle Type
Door Height (in.)
Door Lock Style
Door Locks & Knobs Product Type
Door Material
Door Opening Height (In.)
Door Opening Width (In.)
Door Overlay
Door Shape
Door Style
Door Style Modern
Door Style Traditional
Door Swing
Door Swing/Style
Door Thickness (in.)
Door Type
Door Width (in.)
Double Fitting Size
Downdraft Exhaust
Downrod Included
Downrod Length (in.)
Downrod Length (Inches)
Downspout Size (in. )
Downspout Type
Drain Connection Diameter (Inches)
Drain Cover Type
Drain Finish
Drain Hose Included
Drain Included
Drain Kit Included
Drain Location
Drain Material
Drain Required
Drain Style
Drainage Holes
Drawer Slide Weight Rating (lbs.)
Drawer Type
Drawers
Drawers Included
Drill Bit Type
Drill Bit Type(s) Included
Drill/ Driver Type
Drilling Depth (in)
Drinking Water Safe
Drive
Drive Links
Drive Size
Drive Size (in.)
Drive Style
Drive Time
Drive Type
Drop Cloth Length (ft.)
Drop Cloth Material
Drop Sensor
Dry Options
Dry time (hours)
Dry to Touch (min.)
Dry To Touch Time (hh:mm)
Dryer Part Type
Dual Evaporator Cooling System
Dual USB-A outputs
Duct Compatible Sizes
Duct Type
Duct Width (in.)
Durability
Duration of Effectiveness
Dusk-to-Dawn Sensor
Dust Collection Method
Dust collection type
Dust Management
Duty Rating
Duty Type
Easy Care
Easy Installation
Easy-Cleaning Nozzles
Eco-Friendly
Edge Bore Size
Edge Cleaner Included
Edge Detail
Edge Profile
Edge Type
Educational Focus
Efficiency Level
Electrical Class
Electrical Features
Electrical Product Type
Electrical Tools Features
Electricity Required for Blower
Electronic Speed Control
Electronic/Mechanical
Electronics Condition
Electronics Features
Electronics Included Components
Element #1 Size in Inches
Element #1 Type
Enclosed Fixture Rated
Enclosure Type
End Panel Type
Energy Consumption (kWh/year)
Energy Efficiency Ratio (EER)
Energy Efficiency Tier Rating
Energy Saving
ENERGY STAR Certified
Energy Star Qualified
Engine Cycles
Engine Displacement (cc)
Engine Make
Engine Torque (ft.-lb.)
Engine Type
Enhancements
EPA Registration Number
Ergonomic Handle(s)
Escutcheon Diameter (in.)
Escutcheon Width (Inches)
Estimated Charge Time
Euro Shams Included
Exhaust Fan Maximum Capacity (CFM)
Exhaust Fan Speeds
Exhaust Max CFM
Exhaust Vent Location
Extended Hose Length (in.)
Extension Ladder Average Reach Height (ft.)
Extension Ladder Maximum Height (ft.)
Extension Ladder Minimum Height (ft.)
Exterior bath shape
Exterior Color/ Finish
Exterior Fixture Type
Exterior height (in.)
Exterior Lighting Accessory Type
Exterior Lighting Product Type
Exterior Material
Exterior width (in.)
Eye Protection Type
Eyewear Features
Fabric Care
Fabric Color Family
Fabric Contents
Fabric Name
Fabric Protectant
Fabric Type
Fabric Weight Type
Face Type
Face Weight (oz./ sq.yd.)
Faced/Unfaced
Faceplate Depth (in.)
Faceplate Height (in.)
Faceplate Width (in.)
Fade Resistant
Fan
Fan Blade Span (in.)
Fan Box Height (Inches)
Fan Box Width (Inches)
Fan diameter (in.)
Fan Features
Fan Mode
Fan Sound Level (Sones)
Fan Type
Fastener Callout Size
Fastener Color
Fastener Head Width (in.)
Fastener Length (in.)
Fastener Material
Fastener Plating
Fastener Type
Fastener/Connector Material
Fasteners included
Fastening Base Material
Faucet Finish
Faucet Flow Rate (gallons per minute)
Faucet Handle Type
Faucet Height (in.)
Faucet Hole Fit
Faucet Hole Spacing
Faucet Hole Spacing (in.)
Faucet Included
Faucet Mount Type
Faucet Type
Features
Feminine Wash
Fence Application
Fence Included
Fencing Installation Type
Fiber Content
Field of View
Figure Material
Filament Color
Filament Style
Fill Material
Filling Content
Filter Change Indicator
Filter Frame Material
Filter Material
Filter Monitor
Filter Performance Rating (FPR)
Filter Replacement Model
Filter Type
Filter Use
Filtered or Filterless
Filters
Filters 2,4-D
Filters Benzene
Filters Cysts
Filters Lead
Filters P-Dichlorobenzene
Filters Toxaphene
Filtration Method
Fingerprint-Resistant
Finial Length
Finish
Finish Family
Finish Type
Finished End
Finished Face (in.)
Fire Pit Shape
Fire Rating (UL 790)
Fire Resistant
Fire Test Duration
Firebox Depth (in.)
Firebox Height (in.)
Firebox Width (in.)
Fitment
Fits 2 x 6 Walls
Fits Amana
Fits Brand/Models
Fits Brands
Fits Deck Size (in.)
Fits Door Thickness
Fits Electrolux
Fits Frigidaire
Fits Hisense
Fits Jenn-Air
Fits Kenmore
Fits KitchenAid
Fits LG
Fits Maytag
Fits Midea
Fits Models
Fits No. of Burgers
Fits Opening Width (in.)
Fits Side-by-Side Refrigerators
Fits Size
Fits Whirlpool
Fitted
Fitter Width (in.)
Fitting 1 size
Fitting 2 size
Fitting 3 size
Fitting Diameter (in.)
Fitting or Connector Type
Fitting size (in.)
Fitting Size Dimensions
Fitting type
Fitting/ Connector Collection
Fixed or portable
Fixture Color Family
Fixture Color/Finish
Fixture Depth (in.)
Fixture Height (in.)
Fixture Height (Inches)
Fixture Length (Inches)
Fixture Material
Fixture Weight (lb.)
Fixture Width (in.)
Fixture Width (Inches)
Flag length (in.)
Flame Retardant
Flashlight Features
Flashlight Type
Flavor
Flavor Name
Floor Care Features
Floor Cleaning Type
Floor Planter Type
Flooring and Tile Look
Flooring Compatibility
Flooring Look
Flooring Material Features
Flooring Product Type
Flooring Tool Features
Flooring Type
Flow rate (gallons per minute)
Flow Rate (GPM)
Fluid Ounces
Fluoride Reduction (%)
Flush Technology
Flushing Technology
Flushing Type
Fly type
Focal Length
Fold-Up/Easy Storage
Folding Table Type
Foot-Pedal Operated
Footwear Style
For Indoor Dogs
For Use in Basements
For Use in Bathrooms
For Use in Bedrooms
For Use in Crawlspaces
For Use in Dining Rooms
For Use in Duct
For Use in Entryways
For Use in Floors
For Use in Foyers
For Use in Garages
For Use in Kid's Rooms
For Use in Kitchens
For Use in Living Rooms
For Use in Masonry
For Use in Offices
For Use in Showers
For Use in Vents
For Use in Windows
For Use on Appliances
For Use on Carpet and Rugs
For Use on Composite
For Use on Concrete/Masonry
For Use on Driveway
For Use on Drywall
For Use on Floors
For Use on Grout
For Use on Hardwood
For Use on Hardwood Floors
For Use on Laminate
For Use on Patios
For Use on Plastic
For Use on Sloped Ceilings
For Use on Tile
For Use on Vinyl
For Use on Wood
For Use with Backsplashes
For Use with Cleaning Supplies
For Use with Concrete Block
For Use with Decking
For Use with Elastomerics
For Use with Entry Door
For Use with Files
For Use With Fireplaces
For Use with Flat Roofing
For Use with Floors & Ceilings
For Use with Furniture & Cabinets
For Use with Kitchen Backsplashes
For Use with Lacquers
For Use with Mobile Homes
For Use with Oil Paints
For Use with Plaster
For Use with Pools
For Use with Pots and Pans
For Use with RVs
For Use with Skin Care
For Use with Spices
For Use with Stacked Laundry Centers
For Use with Stains
For Use with Tile
For Use with Walls
For Use with Wood Shakes
For Use with Woodworking Projects
Form
Formulation
Forward and Reverse Switch Included
Foundation
Fragrance Concentration
Fragrance Family
Frame Color
Frame Edge Type
Frame Finish
Frame Length
Frame Material
Frame Primary Finish
Frame Steel Gauge
Frame style
Frame Type
Framing Type
Freezer Capacity
Freezer Door Type
Freezer Features
Freezer type
Freq. Response
Front and Rear Doors
Front Product Width (in.)
Front Wheel Size (in.)
Frost-Free
Frosted
Fuel Tank Capacity (gal.)
Fuel Tank Capacity (oz.)
Fuel Technology
Fuel Type
Fully Welded Seams
Function Type
Furniture Features
Furniture Fit
Fuse Rating
Fused
Gallons Per Flush
Gallons Per Minute
Garage Door Part/Accessory Type
Garbage Disposal Part Type
Garden Fencing Type
Garden Tool Handle Style
Gas Type
Gate Placement
Gate Style
Gauge
Gender
General Features
General Part Type
Generator Voltage
GFCI Outlet Included
GFCI Protection
Glass Shade Type
Glass Type
Glass/Lens Type
Glazing Type
Gloss
Glove Features
Glove Material
Glove Size
Glove Type
Gluten-Free
Grade
Grams Per Square Meter
Grate Shape
GREENGUARD Gold Certified
Grid Pattern
Grid Width (in.)
Grill Color Family
Grill Compatibility
Grill Grate/Surface Material
Grill Material
Grill Shape
Grill Tools Included
Grill/Smoker Category
Grill/Smoker Features
Grill/Smoker Fuel Type
Grille Shape
Grille Type
Grilling Option
Grilling Tools & Utensils Features
Grind chamber capacity (oz.)
Grind Stage
Grinder Switch Type
Grinding Speed (RPM)
Grommet Material
Grooves
Gross weight
Ground Bar Installed
Grounded
Grounding
Gutter Part Type
Gutter System Product
Hair Color
Halloween Decor Theme
Hammer Type
Hand orientation
Hand Shower Handle Length (in.)
Hand Tool Type
Handheld Shower Head Diameter (Inches)
Handheld Shower Head Material
Handle
Handle grip length (in.)
Handle Length
Handle length (ft.)
Handle Length (in.)
Handle Length (Inches)
Handle Location
Handle Material
Handle Shape
Handle Style
Handle Type
Handle(s) Included
Handleset Product Type
Hanging
Hanging Device
Hanging method
Hanging style
Hard Drive Speed
Hard Hat Type
Hardware Color Family
Hardware Color/Finish
Hardware Color/Finish Family
Hardware Finish Family
Hardware Included
Hardware Required
Hardwiring
Hat Size
Head Pressure (ft.)
Head Shape(s)
Head Style
Head Type
Headphone Jack(s)
Health Facts
Healthcare Supplies Features
Heart Health Formula
Heat Output (BTU/hour)
Heat rating (BTU/hour)
Heat Resistant
Heated
Heated Zone Location
Heater Included
Heater Type
Heating & Cooling System Type
Heating BTU Rating (BTU)
Heating Method
Heating Technology Type
Height
Height - Maximum (in)
Height - Minimum (in)
Height (in.)
Height (Inches)
Height Above Counter (Inches)
Height Adjustability
Height Measurement
Height to Top (in.)
Height to Top of Door Hinge (in.)
Height to Top of Refrigerator Case (in.)
Height to Top of Refrigerator Door (in.)
Height With Lid Open 90 Degrees (In)
Helps Remove
HEPA Filter
Hidden storage
High Efficiency
Hinge Features
Hinge Location
Hinge Material
Hinge Type
Hinge Visibility
Hip & Joint Care Formula
Holding Capacity (cu in.)
Holding tank capacity (liters)
Holds up to
Hole Saw Diameter (in)
Holiday Decor Product Type
Horsepower (hp)
Hose Diameter (in.)
Hose Diameter (in)
Hose Included
Hose Length
Hose Length (Feet)
Hose Length (ft.)
Hose Material
Hose Type
Hot Water Use
House Hold Size
Housing Color
Housing Color Family
Housing depth (in.)
Housing height (in.)
Housing Length (in.)
Housing Material
Housing Width (in.)
Hub Required
HUD Approved
Humidifier Tank Capacity (Gallons)
Humidity Sensor
Hybrid Capable
IC Rating
Ice Machine Type
Ice Maker Features
Ice Production per Day (lb.)
Ice Storage Capacity (lb.)
Ice Type
Ice/Water Dispenser
Ideally Used For
Ideally Used With
Ignition Type
Image Sensor Type
Immunity Care Formula
Impact Driver Capability
Impacts Per Minute
Impeller Material
Included
Included Accessories
Included Bench Components
Included Components
Included in Combo
Included Items
Included Parts
Includes
Includes Grill Cover
Indicator Light
Individual Battery Weight
Individual Container Size (oz.)
Individual Product Height (in.)
Individual product length (in.)
Individual Product Width (in.)
Individual/Set
Indoor/Outdoor
Induction Heating
Industry or Government Certifications
Industry Standard Ladder Height (ft.)
Ingredients
Inlet Diameter (In.)
Inner bowl front to back length (in.)
Inner bowl side to side width (in.)
Inner Diameter Unit of Measurement
Input
Input Sensitivity
Input Wattage (watts)
Inseam
Install Temperature (F)
Installation
Installation Depth
Installation Location
Installation Locking Mechanism
Installation Method
Installation Position
Installation Type
Installs Over Subfloor
Insulated
Insulation Accessory Type
Insulation Features
Insulation Location
Insulation R-Value
Insulation Type
Integrated Adjustable Height Slide Bar
Integrated Heater
Integrated LED Fixture
Integrated LED Type
Integrated Storage
Intended Use
Interior
Interior Cabinet Depth (in.)
Interior Capacity
Interior Depth (in.)
Interior Dimensions
Interior Furniture Type
Interior Height (in.)
Interior Light Type
Interior Light(s) Type
Interior Width (in.)
Interior/Exterior
Interruption Type
Introducing
IP Rating
IPX Rating
Iron Reduction (%)
Irrigation System Component
Items Required for Standard Installation
Jacket Color
Jacket Material
Jamb Depth (in.)
Jaw Capacity
Jaw Capacity (in.)
Jaw Capacity (Inches)
Jaw Tip Size (in.)
Jaw Width (in.)
Jewelry Tray Included
Jobsite Equipment Type
Joint Type
Keying Type
Keyway
Kids' Menu Option
Kink Free
Kit
Kit includes
Kitchen Cabinet Features
Kitchen Product Type
Knife Type
Knob cross bore diameter (in.)
Knob Diameter (in.)
Knob Height (in.)
Knob housing height (in.)
Knob housing width (in.)
Knob material
Knob Projection (in.)
Knob Shape
Knob style
Knob Width (in.)
Knob/lever bore hole diameter (in.)
Knob/lever cross bore diameter (in.)
Knob/lever housing width (in.)
Knob/lever strike
Knob/lever strike height (in.)
Knob/lever strike width (in.)
Lace Type
Ladder Accessory Type
Ladder Product Type
Ladder Rating
Ladder Type
Laminate Flooring Features
Lamp Base Material
Lamp Design
Lamp Shape
Lamp Type
Landscape Supply Type
Large Capacity
Lead Free
Lead-Free
LED Light
Lego Theme
Length
Length (Feet)
Length (in.) x Width (in.)
Length (Inches)
Length Measurement
Length Unit of Measurement
Lens Color Family
Lens Height
Lens Material
Lens Shading
Lens Width
Level Length (in.)
Lever Grip Length (in.)
Lever housing height (in.)
Lever housing width (in.)
Lever material
Lever style
Lid Color
Lid Material
Lid/Top Mechanism
Life
Life in Hours
Life Stage
Lifestage
Lift range
Lift Rod Included
Lift Rod Strap Included
Lift Systems
Light appearance
Light Beam Angle
Light Bulb Base Code
Light Bulb Base Type
Light Bulb Color
Light Bulb Features
Light Bulb Setup
Light Bulb Shape Code
Light Bulb Type
Light Bulb Type Included
Light Color
Light Connection
Light Control
Light Count
Light Direction
Light Filtration
Light Functions
Light Mode
Light Modes
Light Options
Light Pattern
Light Setting
Light settings
Light Source Type
Light Temperature
Light Type
Lighted
Lighted Length (ft.)
Lighting Body Material
Lighting Effects
Lighting Shade Material
Lighting Switch Type
Lighting Technology
Line Advance System
Line Length (ft.)
Linen Type
Liner Material
Lining
Lining Material
Linkability
Load Capacity (lb.)
Load Capacity Per Set (lb.)
Load Weight Capacity (lb.)
Loading type
Location
Location Type
Location Use
Lock Included
Lock material
Lock Product Type
Lock Type
Lockable
Locking Casters/Wheels
Longevity (months)
Low Flow
Low Profile
Low-Pass Filter
Lowe's Exclusive
Lubrication Type
Lumens
Lumens (Brightness)
Machine Washable
Made from Recycled Material
Magazine Capacity
Magnetic
Magnetic Tip
Magnification Rating
Mailbox Capacity (cu. in.)
Mailbox Size
Mailbox Style
Manufacturer
Manufacturer Color/Finish
Manufacturer model #
MaP Performance Rating
Mat Weight (oz.)
Match Type
Matching Faucets/Accessories Available
Matching Previous (Model #)
Material
Material Application
Material Cut
Material Family
Material Flow Control
Material Safety
Materials Fastened
Max Amps
Max Beam Distance (m)
Max Element Wattage
Max Feed Water Temperature (Fahrenheit)
Max Flow Rate
Max Gallons Per Minute
Max Laser Distance (ft.)
Max Room Size (sq. ft.)
Max Temperature
Max. Airflow (CFM)
Max. Bulb Wattage (W)
Max. Compatible Pipe Size (In.)
Max. Motor Speed (RPM)
Max. Operating Temperature (F)
Max. Stroller Weight Supported
Maximum Air Flow Capacity (CFM)
Maximum air speed (mph)
Maximum Air Volume (CFM)
Maximum Air Watts
Maximum Amperage (A)
Maximum Assembled Height (Inches)
Maximum Bevel Cut Angle - Left (degrees)
Maximum Bulb Wattage
Maximum capacity
Maximum compatible pipe size (in.)
Maximum Coverage Area
Maximum Coverage Area (Sq. Feet)
Maximum Coverage Area (sq. ft.)
Maximum Crosscut Capacity at 45 Degrees (L/R)
Maximum Cup Capacity
Maximum Cut Depth at 45 Degrees (in.)
Maximum Cut Depth at 90 Degrees (in.)
Maximum Cut Diameter (in.)
Maximum Cutting Depth (in.)
Maximum Cutting Height (in.)
Maximum Cutting Path Diameter (in.)
Maximum Cutting Thickness (in.)
Maximum DC Voltage
Maximum Deck Thickness (in.)
Maximum Discharge Flow (gallons/hour)
Maximum Door Thickness (in.)
Maximum Door Thickness (Inches)
Maximum Driveway Clearing Size
Maximum Duct Opening Length (in.)
Maximum Duct Opening Width (in.)
Maximum Expandable Length (in.)
Maximum Fastener Size
Maximum Faucet Height (Inches)
Maximum feed water pressure (psi)
Maximum feed water temperature (F)
Maximum filtered water flow (gallons per min.)
Maximum Fixture Wattage
Maximum Fixture Wattage (Watts)
Maximum Flow Rate (gallons per minute)
Maximum FPM (Feet)
Maximum handle height (in.)
Maximum Handle Length (in.)
Maximum Hanging Length (in.)
Maximum Heat Output
Maximum Heating Area (Sq. Feet)
Maximum Heating Temperature (Fahrenheit)
Maximum Height (in.)
Maximum Height (Inches)
Maximum Height, Floor to Seat Top
Maximum Horsepower (hp)
Maximum Hose Length Capability (Feet)
Maximum Ladder Length (ft.)
Maximum Length (in.)
Maximum Lift Height (in.)
Maximum Light Bulb Wattage (watts)
Maximum Lumens
Maximum Miter Cut Angle - Left (degrees)
Maximum Number of Occupants
Maximum Number of Sets Connected
Maximum Opening (in.)
Maximum Operating Pressure (PSI)
Maximum Operating Temperature Fahrenheit
Maximum Oscillations per Minute
Maximum Percentage of UV Rays Blocked
Maximum Pipe Diameter (in.)
Maximum Pipe or Tube Diameter (in.)
Maximum Power Draw
Maximum Pressure (psi)
Maximum Product Height (in.)
Maximum Product Length (ft.)
Maximum Rock Size (in.)
Maximum Roof Load
Maximum Room Size (sq. ft.)
Maximum RPM
Maximum Screen Size
Maximum Sink Depth (Inches)
Maximum Speed (RPM)
Maximum Table Tilt - Left (degrees)
Maximum Table Tilt - Right (degrees)
Maximum Temperature Setting (F)
Maximum Throwing Distance (ft.)
Maximum tile cut size diagonal (in.)
Maximum Time Setting (Min.)
Maximum Torque (ft.-lb.)
Maximum Tube Capacity (oz.)
Maximum Wattage
Maximum Weight Capacity (lb.)
Maximum Weight Capacity (lbs.)
Maximum Width (in.)
Maximum Working Height (in.)
Maximum working pressure (psi)
Maximum Working Temperature (F)
Maximum Working Temperature (Fahrenheit)
Measurement Accuracy (in.)
Measurement Standard
Measurement System
Measurements
Mechanism type
Medicine Cabinets Size
Melting/Softening Option
MERV Rating (Minimum Efficiency Reporting Value)
Metal Finish
Metallic/Non-Metallic
Metric
Metrics Measured
Micro-USB input
Micron Rating
Microphone
Microwave Cleaner
Microwave Door Release
Microwave Features
Microwave Part Type
Microwave Power
Microwave Presets
Microwave Settings
Microwave Size
Min Chuck Size Required
Min Element Wattage
Min Temperature
Min. Carseat Weight Supported
Minimum Acclimation Period
Minimum Air Flow Capacity (CFM)
Minimum Assembled Height (Inches)
Minimum Blade Length (in.)
Minimum Cabinet Depth (Inches)
Minimum Cabinet Opening (in.)
Minimum Cabinet Size (in.)
Minimum Cabinet Width (Inches)
Minimum compatible pipe size (in.)
Minimum Coverage Area (Sq. Feet)
Minimum Cutting Height (in.)
Minimum Depth Required (Inches)
Minimum Door Thickness (in.)
Minimum Extended length
Minimum Fastener Size
Minimum feed water pressure (psi)
Minimum feed water temperature (F)
Minimum handle height (in.)
Minimum Height (Inches)
Minimum Lift Height (in.)
Minimum operating temperature (F)
Minimum Optimal Temperature (F)
Minimum Pipe Diameter (in.)
Minimum Product Height (In.)
Minimum Product Length (ft.)
Minimum Recommended Operating Pressure (psi)
Minimum Side Air Clearance (In)
Minimum Space Between Shelves (in.)
Minimum Temperature (F)
Minimum tip size
Minimum Weight Supported
Minimum Width (in.)
Minimum Wire Gauge
Minimum working temperature (F)
Minimum Working Temperature (Fahrenheit)
Mirror Height
Mirror Included
Mirror Mounting Hardware Included
Mirror Orientation
Mirror Type
Mirror Width
Mirror Width (in.)
Mirrored
Mitten/glove style
Mobile Product Type
Mobility Product Type
Model #
Model Compatibility
Modular Design
Modular Storage Type
Modular System Type
Moisture removal capacity (pints/day)
Moisture Removal Pints/24 hours
Moisture Resistant
Mold Resistant
Mold/Mildew Resistant
Mop Head Type
Mosaic Pattern
Mosaic Sub Unit Length (in.)
Mosaic Sub Unit Width (in.)
Motion Detection Angle
Motion Sensor
Motor Speed (RPM)
Motor Type
Moulding Type
Mount Location
Mount Post Shape
Mount Style
Mount Type
Mounting
Mounting Bolts Included
Mounting Bracket Included
Mounting Hardware Included
Mounting Location
Mounting Method
Mounting Plate Height (in.)
Mounting Plate Width (in.)
Mounting Position
Mounting Position or Type
Mounting Type
Movement
Mower Deck Width (in.)
Mower Size Type
Multi-connect
Multi-Directional Spray
Multi-Material
Multi-Purpose
Multi-surface
Nail Angle
Nail Coating
Nail Gauge
Nail Gun Angle
Nail Head Style
Nail Length (In.)
Nail Penny Size (d)
Nail Type
Nailer Features
Nails per Box
Nap Size/Thickness (in.)
Native Resolution
Natural
Navigation Path
Needle Type
NEMA Configuration
Net volume
Net weight
Net-Free Area (Sq. In.)
New Construction or Remodel
Night Light Maximum Bulb Wattage
Night Vision Distance (ft.)
No Cut Installation
No of Doors
No of Elements
No of Shelves
No of Temperature Zones
Noise Level (dB)
Noise Level (Sones)
Noise Rating
Noise rating (dB)
Nominal Door Height (in.)
Nominal Door Width (in.)
Nominal Inside Pipe Diameter (In.)
Nominal Lens Aperture Size
Nominal Product Length (ft.)
Nominal Product Width (ft.)
Nominal Size (in.)
Nominal Width (in.)
Non-Contact
Non-Slip Grip
Nose Bridge
Nose bridge width
Nozzle Type
NSF 61 Certified
NSF Certification 42
Number in Pack
Number in Package
Number of Air Filters Included
Number of Attachments
Number of Bags
Number of Base Cushions
Number of Basins
Number of Batteries Included
Number of Batteries Required
Number of beams
Number of Blades
Number of Bowls
Number of Brackets
Number of Bulbs Included
Number of Bulbs Required
Number of Burners
Number of Channels
Number of Charging Ports
Number of Circuits
Number of Compartments
Number of Conductors
Number of Convenience Control Pads
Number of Cooking Zones
Number of cool settings
Number of Cups
Number of Cycles
Number of Dehumidifiers
Number of Doors
Number of Drawers
Number of Elements
Number of Euro Shams Included
Number of Fan Speeds
Number of Faucet Handles
Number of Faucet Holes
Number of Figures
Number of filters included
Number of Finished Sides
Number of Freezer Baskets/Bins
Number of Freezer Shelves
Number of Gangs
Number of Handlebar Positions
Number of Hardhats / Bump Caps
Number of Heat Settings
Number of Holes
Number of Hook Holes
Number of Hooks
Number of Jack Stands
Number of Jets
Number of Keyfobs Included
Number of Knockouts/Holes
Number of Light Bulb Sockets
Number of Light Bulbs
Number of Light Fixtures
Number of Lighting Shades
Number of Lights
Number of Locks
Number of locks in pack
Number of Measurements
Number of One-Touch Cook Options
Number of One-Touch Settings
Number of Outlets
Number of outside pockets
Number of Panels
Number of Phrases
Number of Pieces
Number of Pieces Included
Number of Pins
Number of Plugs Included
Number of Pockets
Number of Poles
Number of Ports
Number of Possible Ice Cube Shapes
Number of Possible Ice Cube Sizes
Number of Power Levels
Number of Programs
Number of Racks
Number of Receptacles
Number of Refrigerator Shelves
Number of Rolls Included
Number of Screws
Number of Sensor Control Pads
Number of Settings
Number of Shams
Number of Shelves
Number of Shelves Included in Cabinet
Number of Shower Pieces
Number of Side Burners
Number of Sinks
Number of Sounds
Number of Spaces
Number of Speeds
Number of Spray Patterns
Number of Spray Settings
Number of Stages
Number of Standard Shams Included
Number of Steps
Number of Stools
Number of Switches
Number of Teeth
Number of Temperature Zones
Number of Temperature/Cooking Controls
Number of Tiers
Number of tips included
Number of Tools (Bonus Tool Not Included)
Number of Total Batteries Included
Number of Towel Holders
Number of Trays
Number of Trim Lines
Number of Tubes Included
Number of USB Ports
Number of USB-C
Number of Vent Speeds
Number of Wheels
Number of Wicks
Number per Package
Nuts Included
Occasion
Odorless
OEKO-TEX Certification Number
OEKO-TEX Certified
OEKO-TEX Institution
Oeko-Tex Standard 100 Label
Oeko-Tex Standard 100 Test Institute
Office Supply Type
OMNI Safety Listing
On-Speaker Volume Control
Operating Temperature (F)
Operation Style
Operational Features
Operational Volume (dB)
Orientation
Origin
Oscillating
Oscillating Tool Attachment Type
Oscillation
Oscillation Arc Range (Degrees)
Oscillations Per Minute (OPM)
OSHA Compliant
Other Items Required for Assembly
Outdoor Compatibility
Outdoor Lighting Features
Outdoor Living Product Type
Outdoor Power Combo
Outdoor Storage Features
Outlet Configuration
Outlet Connection
Outlet Diameter (In.)
Outlet Height (in.)
Outlet Location
Outlet Material
Outlet Type
Outlet Width (in.)
Output
Outside Diameter (Inches)
Outside Length (in.)
Outside Width (in.)
Oven Cooking Process
Oven Features
Oven Interior Depth (in)
Oven Interior Height (in)
Oven Interior Width (in)
Oven Part Type
Overall Capacity (Cu. Feet)
Overall dimensions
Overall Height (in.)
Overall Height (Inches)
Overall Length (Inches)
Overall Product Height (in.)
Overall size
Overall Width (Inches)
Overflow location
Overlay
Overlay Type
Pack Size
Package Contents
Package Count
Package coverage (sq. ft.)
Package Included
Package Includes
Package Quantity
Package Size
Package Type
Package Weight (lbs.)
Packaging
Packaging Type
Padded
Padding Application
Paint Key Features
Paint Tool Product Type
Paint/Stain Clean Up
Paint/Stain Features
Paintable
Pan Shape
Pan Size Sensor
Panel Type
Paneling Appearance
Paneling Features
Paneling Profile
Paneling Type
Pant Leg Type
Pant Style
Parachute for Target
Part Type
Part/Accessory Type
Particles Removed
Patio Furniture Features
Pattern
Pattern Look
Pattern Name
Pattern Repeat Distance (in.)
Pattern Type
Patterned
Peak Power
Peelable
PEI Rating
Perfect Size
Permanent Filter
Pest Common Name
Pest Control Type
Pet Brush
Pet Type
PEX Fitting Type
PEX Type
Phase Type
Piece 1
Piece 1 Quantity
Piece 2
Piece 2 Quantity
Piece 3
Piece 4
Pile Height
Pile Height (in.)
Pile Height Type
Pile type
Pillow Shape
Pillow Size
Pilot Bit Included
Pipe Cutter Type
Pipe Features
Pipe Hangers & Supports Type
Pipe Included
Pipe or Fitting Product Type
Pipe/Rod Size (in.)
Pitcher Capacity
Placement
Plank Length
Plank Width
Plant Support Type
Planter Category
Planter Type
Planter Volume (Quarts)
Platform Length (ft.)
Platform Width (in)
Playback time
Plier Type
Plug Configuration
Plug Housing Material
Plug Type
Plug/Connector
Plumbing Part Type
Plunger Included
Pneumatic
Pocket Depth
Pocket Depth (in.)
Point Type
Pool PEI Rating
Pop-Out
Pop-Up Body Included
Popular Sizes
Portability
Portable
Postmaster General Approved
Pots & Planters Type
Potting Capacity (Cu. Feet)
Power
Power Connection
Power cord
Power Cord Included
Power Distribution Features
Power Element
Power Level(s)
Power Options
Power Source
Power Tool Accessory Type
Power Tool Features
Power Type
Power Type Required
Power/Fuel Type
Prelit/Unlit
Preset Cooking Options
Pressure Rating (PSI)
Pressure Treated
Pricing_Length x Pack Size
Primary Construction
Primary Cooking Space (sq. in.)
Primary Filter Type
Primary item stored
Primary Location
Primary Material
Privacy
Product Depth
Product Depth (in.)
Product Diameter (in.)
Product Dimensions
Product Form
Product Height
Product Height (ft.)
Product Height (in.)
Product Height (in)
Product Height x Width (in.)
Product Length (ft.)
Product Length (ft)
Product Length (in.)
Product Length (in)
Product Name
Product Size
Product Thickness
Product Thickness (in.)
Product thickness (mil)
Product Thickness (mm)
Product Type
Product Warning
Product Weight (lb.)
Product Weight (lbs.)
Product Width
Product Width (ft.)
Product Width (ft)
Product Width (in.)
Product Width (in)
ProductType
Professional Paint Supplies & Values
Programmable
Projection (in.)
Projection (Inches)
Projection from Wall (Inches)
Projector Type
Protection Against
Protective Equipment Features
Protective Features
Protective Qualities
Pull Length (in.)
Pull Projection (in.)
Pulldown Sprayer
Pump Switch Type
Pump Type
Quantity
Quilt Style
Quilt/Coverlet Width (in.)
R-Value per Inch
Railing Type
Raised Bed Features
Random orbit
Range Hood Part Type
Range Hood Size (Width)
Range Installation Type
Range Size (Width)
Ratcheting
Rated
Rated Gallons Per Minute
Rated Life (Hours)
Rated Pressure (PSI)
Rating
Re-Key Technology
Reach Height (ft.)
Realism
Rear Wheel Height (in.)
Rear Wheel Size (in.)
Receiver Opening (in.)
Receptacle Configuration
Receptacle Full Indicator
Recessed Lighting Type
Recessed Opening Depth (in.)
Recessed Opening Height (in.)
Recessed Opening Length (In.)
Recessed Opening Width (in.)
Rechargable
Rechargeable
Recirculating Filter
Recommended Age Range
Recommended Ages
Recommended Filler Width (Inches)
Recommended for Deer
Recommended for Gophers
Recommended for Moles
Recommended for Rats
Recommended for Snakes
Recommended Light Bulb Shape
Recommended Light Bulb Shape Code
Recommended Mounting Height (ft.)
Recommended Oil Type
Recommended overlap (in.)
Recommended Room Size
Recommended Room Size (Sq. Feet)
Recommended Spacing (ft.)
Recommended Surfaces
Recommended Terrain
Recommended Use
Recommended Vanity Size (in.)
Reconditioned
Recording Storage
Recycled Materials (%)
Reduces
Reduces Chemicals
Reduces Chlorine Taste and Odor
Reduces Cysts
Reduces Lead
Reduces Pharmaceuticals
Reducing Fitting
Reflective
Refrigerant Compatibility
Refrigeration Dispenser Features
Refrigerator Capacity (Cu. Feet)
Refrigerator Capacity (cu. ft.)
Refrigerator Part Type
Refrigerator Type
Refrigerator Width (in.)
Refurbished
Regulator
Reheat
Reliable Material
Remote Access
Remote Control Included
Remote Controlled
Removable Cushions
Removable Grease Filter
Removable Handheld Vacuum
Removal Type
Removes Dust
Removes Mold
Removes Odors
Removes Pet Dander
Removes Smoke
Removes Water Marks
Replaceable Head
Replacement
Replacement Bulbs and Fuses Included
Replacement Filter Type
Repositionable
Required Door Thickness (in.)
Required Drill Hole Size (in.)
Required Volt Connection
Required, Not Included
Requires Electricity
Requires Hardwired Installation
Requires Hub?
Resolution
Retractable Blades
Retrofit
Reverse Osmosis Filtration
Reversible
Reversible Blades
Reversible Door
Riding Mower Part/Accessory Type
Right Angle
Rim Diameter
Rim Type
Rip Capacity - Left (in.)
RMS Power
Rock Size
Rock Type
Rod and Ball Included
Rod Diameter
Rod Diameter (In.)
Rod/Pole Type
RoHs Compliant
Roll Length
Roll Length (ft.)
Roll or Batt
Rolled Steel Gauge Cutting Capacity
Roller Cover Material
Roofing Accessories & Tool Type
Roofing Product Type
Room Light Bulb Type
Room Placement
Room Size
Room Size (sq. ft.)
Room Size Range
Room/Location
Roomside Installation
Rope Configuration
Rope Diameter (in.)
Rotation
Rotation Direction
Rough In Size
Rough Opening Height (in.)
Rough Opening Width (in.)
Rough-In Size
Router Base Type
Rubber tip
Rug Material
Rug material 2
Rug pile height
Rug Weight (lbs.)
Rung/Step Depth (in.)
Rung/Step Material
Running Wattage
Runtime (hours)
Saddle Diameter (in.)
Safer For Kids
Safer for Plants
Safety & Security Product Type
Safety & Traffic Control Type
Safety and Security Features
Safety Apparel Product Type
Safety Equipment Features
Safety Features
Safety Listing
Sag Resistant
Sample Available
Sand Type
Sanding Grade
Saw Blade Material
Saw Drive Type
Saw Type
Scaffold Product Type
Scary
Scent
Scheduling Ability
Sconce Type
Scratch Resistant
Screen Door Type
Screen Resolution
Screw Head Color
Screw Length
Screw Thickness
Screws Included
Sculpture Theme
Season
Seat back height
Seat Depth (in.)
Seat Dimensions
Seat Front
Seat Front Type
Seat Height (in.)
Seat Height (Inches)
Seat Included
Seat Length (in.)
Seat Material
Seat Size
Seat Width (in.)
Seating Capacity
Seating Type
Secondary Cooking Space (sq. in.)
Secure Docking
Security
Security/ANSI Grade
See-Thru Door
Self Watering
Self-Cleaning Wand
Self-Closing
Self-Drilling
Self-Emptying
Self-Locking
Self-Tapping
Self-Test
Sensitive Stomach Care Formula
Sensor Activation
Sensor Cooking Controls
Series
Series Name
Series Type
Service For
Set
Set Includes
Set/Individual
Set/Single
Settings
Shackle clearance (in.)
Shade Color Family
Shade Diameter (in.)
Shade Fitter Type
Shade Material
Shade Product Type
Shade Shape
Shade Type
Shade Variation
Shaft Height (Inches)
Shaft Length (in.)
Shaft Type
Sham Length (in.)
Sham Width (in.)
Shank Diameter
Shank Style
Shank Type
Shape
Sheen
Sheet or Roll
Sheet/ Pillowcase Fabric
Shelf Color/Finish
Shelf Depth (in.)
Shelf Height (in.)
Shelf Material
Shelf Material - Freezer
Shelf Material - Refrigerator
Shelf Material Type
Shelf Thickness (in.)
Shelf Type
Shelf Weight Capacity (lb.)
Shelf width (in.)
Shell Material
Shielded
Shipped Item Dimensions (In Box)
Shipped Item Weight (In Box)
Shoe Size
Shoe Width
Shop Type
Shower Curtain Liner
Shower Curtain Width
Shower Floor Compatibility
Shower Head Shape
Shower Head Size
Shower Seat Type
Shower Type
Showerhead face diameter (in.)
Side Length (in.)
Single Fitting Size
Single Panel Weight
Single/double-sided blade
Sink Accessory Type
Sink Color
Sink Color Family
Sink Drain Opening (In.)
Sink Finish Type
Sink Front to Back Width (in.)
Sink Gauge
Sink Left to Right Length (in.)
Sink Location
Sink Material
Sink Mount Type
Sink Shape
Sink Top to Bottom Depth (in.)
Sink Type
Size
Size - Measurement (Inches)
Size (in.)
Size of Yard
Skin & Coat Care Formula
Skin Tone
Slatwall Accessory Type
Sleep Mode
Sleep Position
Sleeve Length
Slide Extension
Slide Length (in.)
Slide System
Slipcover Design
Slipcover Type
Slow Close Feature
Small Appliances Color Family
Small Electric Product Type
Smart Compatible
Smart Features / Operating System
Smart Home
Smart Home Protocol
Smart Technology
Smartphone Enabled
Snow Equipment Product Type
Soaking Depth (in.)
Soap or Lotion Dispenser
Socket Depth
Socket Type
Soft Close
Soft Close Drawers
Solar Heat Gain Coefficient
Sold As
Solder Weight (oz.)
Soldering Product Type
Sones Rating - Horizontal
Sound Barrier
Sound Effect
Sound Rating Range (Decibels)
Space Between Bulbs (in.)
Space between grommets (ft.)
Speaker Included
Specialty Nailer Type
Species Look
Specifications Dimensions
Specifications Size
Speed (rpm)
Speed Cook
Spot Cleaning
Spout Cutter
Spout height
Spout Height (in.)
Spout reach
Spout Reach (in.)
Spout Swivel Type
Spout Type
Spray and Stream
Spray Pattern
Spray Settings
Square Footage Coverage per Package (sq. ft.)
Square Footage Per Piece (Sq. Feet)
Squares (100sq. Ft)/Roll
Squeegee Included
Stackable
Stage Count
Stage Type
Stain Resistant
Stainless Steel Refill Tube
Stair Part Type
Stand Type
Standard Sham
Standard Shams Included
Standout (ft.)
Staple Crown Type
Staple Leg Length
Staple Material
Staple Type
Start Type
Starting Wattage
Steam Cook
Steam Function
Steel Toe
Step Ladder Maximum Height - Closed (ft.)
Step Ladder Minimum Height - Open (ft.)
Step Rise (in.)
Stick Vacuum Type
Storage Capability
Storage Capacity
Storage Capacity (cu. ft.)
Storage Depth (in.)
Storage Drawer
Storage Drawer Capacity (lbs.)
Storage Features
Storage Height (ft.)
Storage Product Type
Storage Temperature
Storage Width (in.)
Stove Part Type
Stranded or Solid
Strap length (ft.)
Strap Width (in.)
Strike Height (in.)
Strike Plate Width (in.)
Strike Width (in.)
String Light Style
Strip or Coil
Strokes per Minute
Structural/ornamental
Style
Sub-Brand
Subflooring type
Substrate/Surface Use Type
Suggested Age
Suggested Grout Line Size
Suggested Use
Supplier Stock/Model Number
Supply Lines Included
Surface
Surface Material
Surface Pattern
Surface Recommended
Surface Type
Surge Protection
Suspension Type
Sustainability Claims
Swinging Gate
Switch Height (in.)
Switch Mechanism
Switch Style
Switch Type
Switch-Off Height (in.)
Swivel
Swivel Tips
System Compatible
Table Base Type
Table Height (in.)
Table Length (in.)
Table Width (in.)
Tabletop color
Tabletop Material
Tailpiece Included
Tamper Resistant
Tangle-Free Brush Roll
Tank Capacity (oz.)
Tank Material
Tank Style
Tape Length (ft.)
Tarp Material
Teeth Per Inch
Temperature Control Type
Temperature Range
Temple Length
Terminals
Test Meter Type
Tether Ready
Textile 1
Textile 2
Textile Information
Textile Material
Texture
Texture Type
Theme
Thermostat
Thermostat Compatibility
Thermostat Settings
Thermostat Shape
Thermostat Type
Thickness
Thickness (in.)
Thickness (Inches)
Thickness (mil)
Thickness (Millimeters)
Thickness Measurement
Thread Count
Thread Pitch (mm)
Thread Style
Thread Tape Included
Thread Type
Threads Per Inch (TPI)
Threshold Height (in.)
Threshold Profile
Throat Depth
Throat Depth (in.)
Throw Length (in.)
Throw Type
Tie-Down End Type
Tie-Down Product Type
Tile Features
Tile Finish
Tile Format
Tile Material
Tilting
Time before recoating (hours)
Timer
Timer Included
Timer Type
Tinted
Tip count
Tip Size
Tip-Resistant Hardware
Tire Type
Title 24 Compliant
Toe Type
Toilet Paper Max Capacity
Toilet Repair Kit Type
Toilet Seat Type
Toilet Type
Tool Belt Accessories Features
Tool Belt Type
Tool Box Type
Tool Chest Size
Tool Length (Inches)
Tool Only | Kit
Tool Only Kit
Tool Only| Kit
Tool Set Type
Tool Storage Product Type
Tool Type
Tool Weight (lb.)
Tool Width (Inches)
Tools Included
Tools Product Type
Tools Required
Top Color
Top Color Family
Top Construction
Top Material
Top of Stair Gate
Top Opening
Top Thickness
Top Treatment Size
Top weight (lb.)
Torch Cooling Method
Torque (In-Lbs)
Torque (lb-in)
Torque Maximum (Nm)
Total audio output
Total Bar/Panel Length (Inches)
Total BTU (Btu)
Total Capacity (cu. ft.)
Total Coverage Area (sq. ft.)
Total frame width
Total Number of Keys Included
Total Number of Pieces
Total Package Quantity
Total Weight Capacity (lb.)
Total Wire Length (ft.)
Touchscreen
Touchscreen Compatible
Towel Bar Included
Towel Holder Type
Trade Size (in.)
Transformer Required
Transmission distance
Transparency
Trap Type
Trapway Diameter (in.)
Trapway Size
Trash and Recycling Features
Trash and Recycling Product Type
Tree Shape
Trend
Trending
Trim Kit Included
Trim Kits Available
Trim Profile
Trim Style
Trimmer Attachment Type
Trimmer Line Type
Trimmer Part Type
Trimmer Type
Trip Lever Location
Tub Material
Tube Length (Inches)
Tubing Length (ft.)
Tunable
Turntable
Turntable Width (in.)
Two-Level Lighting
Type
Type of Cuff
Type of Hanging Device
Type of Snow
U-Factor
UL Listing
Umbrella Canopy Diameter (ft.)
Underlayment Options
Underlayment/Barrier Type
Uniform Energy Factor
Unit of Measure
Universal
Universal Fit
Unrolled length (ft.)
Upholstery
Upholstery Material
Urinary Tract Care Formula
Usage
Usage Rating
Usage Type
USB-C input
USB-C output
Use
Use For
Use Location
Use on Fruits/Vegetables
Use Type
Used For
Used with Equipment Type
UV Protection
UV Resistant
Vacuum and Mop Combo
Vacuum Capability
Vacuum Maximum Capacity (Gallons)
Value Pack Contents
Valve Included
Valve Type
Vanity Features
Vanity Top Edge Type
Vanity Top Thickness (in.)
Vanity Type
Vapor Barrier
Variable Speed
Variety Pack
Veneer Type
Vent Hose Exhaust Configuration
Vent Install Type
Vent Location
Vent Material
Vent Style
Vent Type
Vented
Vented or Non-Vented
Vertical Lift (ft.)
Video Signal
Virucide
Voice Control Hub Required
Voice Controlled
Volt (v)
Voltage
Voltage (V)
Voltage (volts)
Voltage Output (volts)
Voltage Rating
Voltage Type
Volts
Volts Required
Volume Control
Waist Size (In.)
Walk Behind Mower Type
Wall Clearance
Wall Decor Type
Wall Height (in.)
Wall Plate Configuration
Wall Plate Included
Wall Plate Material
Wall Types
Washable
Washable Filter
Washers Included
Water capacity (gallons)
Water Capacity (qt.)
Water Depth To Overflow (Inches)
Water Dispenser Included
Water Filter Replacement Model#
Water Filtration
Water Filtration Compatibility
Water Filtration System Type
Water Permeability
Water Protection
Water Resistant
Water source
Water Source to Valve Length (Inches)
Water Temperature
Water Treatment Type
Waterfall
Waterproof
WaterSense Labeled
Watt Equivalence
Watt Hours
Wattage
Wattage (W)
Wattage (watts)
Wattage Equivalance
Wattage Equivalence
Wattage Equivalent
Wattage Output
Watts
Wax Ring Included
Wear Layer Thickness (mil)
Weather Resistant
Weatherproof
Weatherstrip Type
Weave Type
Weight
Weight (lb.)
Weight (lbs.)
Weight Capacity
Weight Capacity (lb.)
Weight Capacity (lbs.)
Weight Capacity (per shelf) (lbs.)
Weight Management Formula
Westminster Bell
Wet Location Use
Wet/Dry
Wet/Dry Attachment & Accessory Type
Wheel Diameter (in.)
Wheel Material
Wheel Size (in.)
Wheeled
White Light Shade
Wi-Fi
Wi-Fi Compatibility
Width
Width (ft) x Length (ft)
Width (in.)
Width (in.) x Height (in.)
Width (in) x Length (in)
Width (Inches)
Width Measurement
Wind Resistant
Window Film Type
Window Handing
Window opening maximum height (in.)
Window opening minimum height (in.)
Window Treatment Product Type
Window Type
Window Use Type
Wire Color
Wire Configuration
Wire Connection Location
Wire Cut Type
Wire Gauge
Wire Stripper Type
Wire Type
Wire-Pulling Feature
Wired Connection Ports
Wired or Wireless
Wireless
Wireless Technology
Wiring Type
Wok weight
Wood Species
Wood Tone
Work Light
Work Pant Type
Work Surface Included
Work Table Length (in.)
Work Table Surface (in.)
Work Table Width (in.)
Working Load Limit (lbs.)
Works With
Works with Amazon Alexa
Works with Android
Works with Apple HomeKit
Works with iOS
Works with SmartThings
Works with Sonos
Works with the Google Assistant
Works with Wink
Workwear Features
Wrench length (in.)
Wrench type
`.trim();

export const KNOWN_ATTR_KEYS: ReadonlySet<string> = new Set(
  KNOWN_ATTR_RAW.split('\n').map(k => k.toLowerCase()),
);

interface TrieNode {
  children: Map<string, TrieNode>;
  isKey: boolean;
}

const ROOT: TrieNode = { children: new Map(), isKey: false };

for (const key of KNOWN_ATTR_KEYS) {
  let node = ROOT;
  for (let i = key.length - 1; i >= 0; i--) {
    const ch = key[i]!;
    let next = node.children.get(ch);
    if (!next) {
      next = { children: new Map(), isKey: false };
      node.children.set(ch, next);
    }
    node = next;
  }
  node.isKey = true;
}

export interface SuffixMatch {
  /** Start index of the matched key inside the input segment. */
  start: number;
  /**
   * Whether the match starts at whitespace, start-of-string, or explicit punctuation (vs camelCase
   * splice).
   */
  delimited: boolean;
}

/**
 * Find the longest known attribute key that forms a suffix of `seg` at a valid left boundary.
 *
 * When `allowZeroSpace` is false, only whitespace / start-of-segment / explicit-delimiter
 * boundaries match. When `allowZeroSpace` is true (concatenated blocks like JCPenney`s `1"Finial
 * Length:` or `3 1/4 InRod Diameter:`), returns the longest match across both delimited and
 * zero-space boundaries so multi-word keys like `Rod Diameter` beat shorter suffixes like
 * `Diameter`.
 */
export function matchKnownAttrSuffix(seg: string, allowZeroSpace: boolean): SuffixMatch | null {
  let node: TrieNode | undefined = ROOT;
  let bestDelimited: number | null = null;
  let bestZeroSpace: number | null = null;

  for (let i = seg.length - 1; i >= 0; i--) {
    const ch = seg[i]!.toLowerCase();
    node = node.children.get(ch);
    if (!node) {
      break;
    }
    if (!node.isKey) {
      continue;
    }
    if (i === 0) {
      bestDelimited = 0;
      continue;
    }
    const prev = seg[i - 1]!;
    if (/[\s.;|\n\r]/.test(prev)) {
      bestDelimited = i;
    } else if (allowZeroSpace && /[a-z0-9)"'°%]/.test(prev) && /[A-Z#]/.test(seg[i]!)) {
      bestZeroSpace = i;
    }
  }

  if (bestDelimited !== null && bestZeroSpace !== null) {
    return bestZeroSpace < bestDelimited
      ? { start: bestZeroSpace, delimited: false }
      : { start: bestDelimited, delimited: true };
  }
  if (bestDelimited !== null) {
    return { start: bestDelimited, delimited: true };
  }
  if (bestZeroSpace !== null) {
    return { start: bestZeroSpace, delimited: false };
  }
  return null;
}
