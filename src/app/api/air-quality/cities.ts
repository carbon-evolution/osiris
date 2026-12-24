/** Cities shown in the air quality feed: name, ISO country, latitude, longitude. */
export const CITIES: readonly (readonly [string, string, number, number])[] = [
  // Taiwan
  ['Taipei', 'TW', 25.05, 121.53], ['Taoyuan', 'TW', 24.99, 121.31], ['Hsinchu', 'TW', 24.80, 120.97], ['Taichung', 'TW', 24.15, 120.68],
  ['Chiayi', 'TW', 23.48, 120.45], ['Tainan', 'TW', 22.99, 120.21], ['Kaohsiung', 'TW', 22.62, 120.31], ['Hualien City', 'TW', 23.98, 121.60],
  // East Asia
  ['Tokyo', 'JP', 35.69, 139.69], ['Osaka', 'JP', 34.69, 135.50], ['Sapporo', 'JP', 43.06, 141.35], ['Fukuoka', 'JP', 33.60, 130.42],
  ['Seoul', 'KR', 37.57, 126.98], ['Busan', 'KR', 35.10, 129.04], ['Pyongyang', 'KP', 39.03, 125.75], ['Ulaanbaatar', 'MN', 47.91, 106.88],
  ['Beijing', 'CN', 39.91, 116.40], ['Shanghai', 'CN', 31.22, 121.46], ['Guangzhou', 'CN', 23.12, 113.25], ['Chengdu', 'CN', 30.67, 104.07],
  ['Wuhan', 'CN', 30.58, 114.27], ["Xi'an", 'CN', 34.26, 108.93], ['Harbin', 'CN', 45.75, 126.65], ['Urumqi', 'CN', 43.80, 87.60], ['Hong Kong', 'HK', 22.28, 114.17],
  // South-East Asia
  ['Manila', 'PH', 14.60, 120.98], ['Hanoi', 'VN', 21.02, 105.84], ['Ho Chi Minh City', 'VN', 10.82, 106.63], ['Bangkok', 'TH', 13.75, 100.50],
  ['Chiang Mai', 'TH', 18.79, 98.98], ['Phnom Penh', 'KH', 11.56, 104.92], ['Vientiane', 'LA', 17.97, 102.60], ['Yangon', 'MM', 16.81, 96.16],
  ['Kuala Lumpur', 'MY', 3.14, 101.69], ['Singapore', 'SG', 1.29, 103.85], ['Jakarta', 'ID', -6.21, 106.85], ['Surabaya', 'ID', -7.25, 112.75],
  // South and Central Asia
  ['Delhi', 'IN', 28.65, 77.23], ['Mumbai', 'IN', 19.07, 72.88], ['Kolkata', 'IN', 22.56, 88.36], ['Chennai', 'IN', 13.09, 80.28], ['Bengaluru', 'IN', 12.97, 77.59],
  ['Dhaka', 'BD', 23.71, 90.41], ['Kathmandu', 'NP', 27.70, 85.32], ['Colombo', 'LK', 6.94, 79.85], ['Karachi', 'PK', 24.86, 67.01], ['Lahore', 'PK', 31.56, 74.35],
  ['Kabul', 'AF', 34.53, 69.17], ['Tashkent', 'UZ', 41.26, 69.22], ['Almaty', 'KZ', 43.25, 76.93],
  // Middle East
  ['Tehran', 'IR', 35.69, 51.42], ['Baghdad', 'IQ', 33.34, 44.40], ['Riyadh', 'SA', 24.69, 46.72], ['Dubai', 'AE', 25.08, 55.31], ['Doha', 'QA', 25.29, 51.53],
  ['Kuwait City', 'KW', 29.37, 47.98], ['Tel Aviv', 'IL', 32.08, 34.78], ['Beirut', 'LB', 33.89, 35.49], ['Amman', 'JO', 31.96, 35.95], ['Istanbul', 'TR', 41.01, 28.95], ['Ankara', 'TR', 39.92, 32.85],
  // Europe
  ['London', 'GB', 51.51, -0.13], ['Paris', 'FR', 48.85, 2.35], ['Berlin', 'DE', 52.52, 13.41], ['Madrid', 'ES', 40.42, -3.70], ['Rome', 'IT', 41.89, 12.51], ['Milan', 'IT', 45.46, 9.19],
  ['Warsaw', 'PL', 52.23, 21.01], ['Krakow', 'PL', 50.06, 19.94], ['Vienna', 'AT', 48.21, 16.37], ['Budapest', 'HU', 47.50, 19.04], ['Bucharest', 'RO', 44.43, 26.11], ['Athens', 'GR', 37.98, 23.73],
  ['Belgrade', 'RS', 44.80, 20.47], ['Sofia', 'BG', 42.70, 23.32], ['Kyiv', 'UA', 50.45, 30.52], ['Moscow', 'RU', 55.75, 37.62], ['Novosibirsk', 'RU', 55.04, 82.93], ['Stockholm', 'SE', 59.33, 18.07],
  ['Amsterdam', 'NL', 52.37, 4.89], ['Brussels', 'BE', 50.85, 4.35], ['Lisbon', 'PT', 38.73, -9.15], ['Dublin', 'IE', 53.33, -6.25],
  // Africa
  ['Cairo', 'EG', 30.06, 31.25], ['Algiers', 'DZ', 36.73, 3.09], ['Casablanca', 'MA', 33.59, -7.61], ['Khartoum', 'SD', 15.55, 32.53], ['Addis Ababa', 'ET', 9.02, 38.75], ['Nairobi', 'KE', -1.28, 36.82],
  ['Lagos', 'NG', 6.45, 3.39], ['Kano', 'NG', 12.00, 8.52], ['Accra', 'GH', 5.56, -0.20], ['Dakar', 'SN', 14.69, -17.44], ['Kinshasa', 'CD', -4.33, 15.31], ['Johannesburg', 'ZA', -26.20, 28.04], ['Cape Town', 'ZA', -33.93, 18.42],
  // Americas
  ['New York', 'US', 40.71, -74.01], ['Los Angeles', 'US', 34.05, -118.24], ['Chicago', 'US', 41.85, -87.65], ['Houston', 'US', 29.76, -95.36], ['Denver', 'US', 39.74, -104.98], ['Seattle', 'US', 47.61, -122.33],
  ['Toronto', 'CA', 43.71, -79.40], ['Vancouver', 'CA', 49.25, -123.12], ['Mexico City', 'MX', 19.43, -99.13], ['Monterrey', 'MX', 25.68, -100.32], ['Bogota', 'CO', 4.61, -74.08], ['Lima', 'PE', -12.04, -77.03],
  ['Santiago', 'CL', -33.46, -70.65], ['Buenos Aires', 'AR', -34.61, -58.38], ['Sao Paulo', 'BR', -23.55, -46.64], ['Rio de Janeiro', 'BR', -22.91, -43.18],
  // Oceania
  ['Sydney', 'AU', -33.87, 151.21], ['Melbourne', 'AU', -37.81, 144.96], ['Perth', 'AU', -31.95, 115.86], ['Auckland', 'NZ', -36.85, 174.76],
];
